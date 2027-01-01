/* Korean — lessons + FSRS flashcards. Plain browser JavaScript, no build step.
 * Scheduling: ts-fsrs (MIT), bundled locally as vendor/ts-fsrs.umd.js, global window.FSRS.
 */
(function () {
  'use strict';

  var STORAGE_KEY = 'korean-phase1-progress-v1';
  var NEW_PER_DAY = 10;
  var ADD_CARDS = 5; // new cards added to a round per tap; few, because each one brings later reviews
  var REVERSE_PER_DAY = 5; // of those, how many are known cards starting English to Korean, unless changed in Review
  var RATING_NAMES = { 1: 'Again', 2: 'Hard', 3: 'Good', 4: 'Easy' };
  var $ = function (sel) { return document.querySelector(sel); };
  var $$ = function (sel) { return Array.prototype.slice.call(document.querySelectorAll(sel)); };

  var FSRS = window.FSRS;
  var scheduler = null;

  var app = {
    cards: [],        // flattened course cards, in lesson order
    byId: {},         // id -> card
    progress: null,   // { version, cards: { id: { card, reviews, lastRating, lastReview } }, reverse: same shape, for English to Korean, daily: { date, newCount, reverseCount } }
    session: null,    // { queue: [keys, see "two directions"], revealed: bool, unit: section it came from or null, added: last number added }
    goals: [],        // { title, cards: [ids] }
    practice: null,   // { mode, queue, total, right, fresh, met, intro, answered, picked, tiles }
    practiceFrom: 'new', // what Practice draws on: 'new' (started words plus new ones), 'mine', or a unit id
    openUnits: { u1: true }, // unit id -> true while expanded in Lessons
    librarySort: 'use', // or 'difficulty'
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
    return {
      version: 1, cards: {}, daily: { date: '', newCount: 0, reverseCount: 0 },
      reverse: {},               // card id -> its own schedule for English to Korean, separate from cards
      reversePerDay: REVERSE_PER_DAY, // 0 pauses English to Korean but keeps its progress
      produced: {},              // card id -> times answered correctly in Practice
      days: {},                  // 'YYYY-MM-DD' -> true, for each day with any study
      extras: {},                // optional unit id -> true when switched on
      tripDate: '2027-10-01',
      appKeyboard: true
    };
  }

  function readEntries(raw) {
    var out = {};
    Object.keys(raw || {}).forEach(function (id) {
      if (!app.byId[id]) return; // ignore cards that are not in this course
      var entry = raw[id];
      if (!entry || !entry.card) return;
      var c = entry.card;
      var due = new Date(c.due);
      if (isNaN(due.getTime()) || typeof c.state !== 'number') return;
      c.due = due;
      if (c.last_review) c.last_review = new Date(c.last_review);
      out[id] = {
        card: c,
        reviews: Number(entry.reviews) || 0,
        lastRating: entry.lastRating || '',
        lastReview: entry.lastReview || ''
      };
    });
    return out;
  }

  // Turn stored JSON back into a usable progress object. Returns null if the shape is wrong.
  function normalizeProgress(raw) {
    if (!raw || typeof raw !== 'object' || !raw.cards || typeof raw.cards !== 'object') return null;
    var out = emptyProgress();
    out.cards = readEntries(raw.cards);
    out.reverse = readEntries(raw.reverse); // missing in progress saved before version 16
    if ([0, 3, 5, 7].indexOf(raw.reversePerDay) >= 0) out.reversePerDay = raw.reversePerDay;
    if (raw.daily && typeof raw.daily === 'object') {
      out.daily = { date: String(raw.daily.date || ''), newCount: Number(raw.daily.newCount) || 0, reverseCount: Number(raw.daily.reverseCount) || 0 };
    }
    Object.keys(raw.produced || {}).forEach(function (id) {
      if (app.byId[id]) out.produced[id] = Number(raw.produced[id]) || 0;
    });
    app.units.forEach(function (u) { if (u.optional && raw.extras && raw.extras[u.id]) out.extras[u.id] = true; });
    Object.keys(raw.days || {}).forEach(function (k) { if (/^\d{4}-\d\d-\d\d$/.test(k)) out.days[k] = true; });
    if (/^\d{4}-\d\d-\d\d$/.test(raw.tripDate)) out.tripDate = raw.tripDate;
    if (typeof raw.appKeyboard === 'boolean') out.appKeyboard = raw.appKeyboard;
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
    if (app.progress.daily.date !== k) app.progress.daily = { date: k, newCount: 0, reverseCount: 0 };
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

  function audioNote(text) {
    var box = $('#voice-note');
    box.textContent = text || '';
    box.hidden = !text;
  }

  // Recordings are bundled, so audio does not depend on the phone having a Korean voice.
  // They are held as blobs: Safari will not play media that a service worker serves whole,
  // and play() must run directly inside the tap.
  var player = new Audio();
  var clips = {};     // file name -> object URL
  var lastTap = 0;

  // '-slow2' clips come from make-slow.py. They replaced the faster '-slow' ones in version 18.
  function clipName(card, slow) { return card.id + (slow ? '-slow2' : '') + '.mp3'; }

  function loadClip(name) {
    if (clips[name]) return Promise.resolve(clips[name]);
    return fetch('audio/' + name).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.blob();
    }).then(function (blob) {
      if (!clips[name]) clips[name] = URL.createObjectURL(blob);
      return clips[name];
    });
  }

  // Save every recording for offline use, a few at a time, in a cache that survives app updates.
  // Bump AUDIO_CACHE here and in sw.js only when existing recordings change.
  var AUDIO_CACHE = 'korean-audio-v1';
  var saving = false;

  function saveAudioOffline() {
    if (!('caches' in window) || saving) return;
    saving = true;
    var names = [];
    app.cards.slice().sort(function (a, b) { return isActive(b) - isActive(a); }).forEach(function (c) {
      names.push(clipName(c, false), clipName(c, true));
    });
    var total = names.length, done = 0, failed = 0;
    function report() {
      setText('#audio-state', done + failed < total ? 'Saving audio for offline use: ' + done + ' of ' + total + '.' :
        failed ? 'Audio saved for offline use: ' + done + ' of ' + total + '. The rest will be saved next time you open the app online.' :
          'All audio is saved for offline use.');
    }
    caches.open(AUDIO_CACHE).then(function (cache) {
      function next() {
        var name = names.shift();
        if (!name) return undefined;
        return cache.match('audio/' + name).then(function (hit) { return hit || cache.add('audio/' + name); })
          .then(function () { done++; }, function () { failed++; })
          .then(function () { report(); return next(); });
      }
      return Promise.all([next(), next(), next(), next(), next(), next()]).then(function () {
        // The faster slow clips used before version 18 only take up space now.
        return cache.keys().then(function (keys) {
          return Promise.all(keys.filter(function (k) { return /-slow\.mp3$/.test(new URL(k.url).pathname); })
            .map(function (k) { return cache.delete(k); }));
        });
      });
    }).catch(function () { setText('#audio-state', 'This browser could not save audio for offline use.'); })
      .then(function () { saving = false; });
  }

  // Keep recordings for cards being studied ready in memory, so they play at once.
  function preloadClips() {
    app.cards.filter(function (c) { return isActive(c) && app.progress.cards[c.id]; }).forEach(function (card) {
      [false, true].forEach(function (slow) {
        loadClip(clipName(card, slow)).catch(function () { /* retried on tap */ });
      });
    });
  }

  function playCard(card, slow) {
    var name = clipName(card, slow);
    var tap = ++lastTap;
    audioNote('');
    if ('speechSynthesis' in window) window.speechSynthesis.cancel();

    function start(url, rate) {
      if (tap !== lastTap) return undefined; // a newer tap replaced this one
      player.defaultPlaybackRate = rate || 1; // setting src resets the speed to this
      player.src = url;
      return player.play();
    }
    function failed(err) {
      if (tap !== lastTap || (err && err.name === 'AbortError')) return;
      if (err && err.name === 'NotAllowedError') {
        audioNote('Your browser blocked the sound. Tap the button again.');
      } else if (!speakWithDevice(card.speak, slow ? 0.4 : 0.9)) {
        audioNote('Could not play this recording. Check your connection, then tap again.');
      }
    }

    if (clips[name]) Promise.resolve(start(clips[name])).catch(failed);
    else {
      loadClip(name).then(function (url) { return start(url); }, function (err) {
        if (!slow) throw err;
        // Offline before the slow clip was saved: slow the normal one down instead.
        return loadClip(clipName(card, false)).then(function (url) { return start(url, 0.55); });
      }).catch(failed);
    }
  }

  // Fallback only. Returns false when the device has no Korean voice.
  function speakWithDevice(text, rate) {
    var voice = pickKoVoice();
    if (!voice) return false;
    var u = new SpeechSynthesisUtterance(text);
    u.voice = voice;
    u.lang = 'ko-KR';
    u.rate = rate;
    window.speechSynthesis.speak(u);
    return true;
  }

  /* ---------- word-by-word breakdowns ---------- */

  // data/breakdowns.json: "cards" holds one line per part of a phrase, "text | meaning | piece + piece | note";
  // the last two are optional. "pieces" explains each piece. A {tag} tells look-alike pieces apart and is never shown.
  var breakdowns = { pieces: {}, cards: {} };

  function breakdownFor(card) {
    return (breakdowns.cards[card.id] || []).map(function (row) {
      var f = row.split(' | ');
      return {
        text: f[0], meaning: f[1], note: f[3] || '',
        pieces: (f[2] ? f[2].split(' + ') : []).map(function (key) {
          return { form: key.replace(/\{.*\}/, ''), gloss: breakdowns.pieces[key] || '' };
        })
      };
    });
  }

  function span(cls, text, korean) {
    var el = document.createElement('span');
    el.className = cls;
    el.textContent = text;
    if (korean) el.lang = 'ko';
    return el;
  }

  // Write Korean into el with each part tappable. If the parts don't match the text, it stays plain.
  // Only call this once the answer may be seen.
  function fillTappable(el, text, card) {
    var at = 0, nodes = [];
    var ok = breakdownFor(card).every(function (part) {
      var start = text.indexOf(part.text, at);
      if (start < 0) return false;
      nodes.push(document.createTextNode(text.slice(at, start)), tappable(part));
      at = start + part.text.length;
      return true;
    });
    el.textContent = ok ? '' : text;
    if (!ok) return;
    nodes.push(document.createTextNode(text.slice(at)));
    nodes.forEach(function (n) { el.appendChild(n); });
  }

  function tappable(part) {
    var el = span('word', part.text, true);
    el.tabIndex = 0;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-expanded', 'false');
    el.addEventListener('click', function (e) {
      e.stopPropagation(); // in Lessons, a tap on the row around it closes the card
      var wasOpen = el.classList.contains('on');
      closeTip();
      if (!wasOpen) openTip(el, part);
    });
    el.addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.click(); }
    });
    return el;
  }

  function closeTip() {
    $$('.tip').forEach(function (t) { t.remove(); });
    $$('.word.on').forEach(function (w) { w.classList.remove('on'); w.setAttribute('aria-expanded', 'false'); });
  }

  function openTip(el, part) {
    var host = el.closest('.tip-host');
    var tip = document.createElement('div');
    tip.className = 'tip';
    tip.setAttribute('role', 'status');
    var head = line('tip-head', '');
    head.appendChild(span('tip-kr', part.text, true));
    head.appendChild(document.createTextNode(' ' + part.meaning));
    tip.appendChild(head);
    part.pieces.forEach(function (piece) {
      var row = line('tip-piece', '');
      row.appendChild(span('tip-form', piece.form, true));
      row.appendChild(span('', piece.gloss));
      tip.appendChild(row);
    });
    if (part.note) tip.appendChild(line('tip-note', part.note));
    var lines = el.getClientRects();
    tip.style.top = lines[lines.length - 1].bottom - host.getBoundingClientRect().top + 8 + 'px';
    host.appendChild(tip);
    el.classList.add('on');
    el.setAttribute('aria-expanded', 'true');
    tip.scrollIntoView({ block: 'nearest' });
  }

  // The full breakdown, for a card's description. Returns null for cards that have none.
  function breakdownList(card) {
    var parts = breakdownFor(card);
    if (!parts.length) return null;
    var box = document.createElement('div');
    box.className = 'parts';
    box.appendChild(line('parts-title', 'Part by part'));
    parts.forEach(function (part) {
      var head = line('part', '');
      head.appendChild(span('part-kr', part.text, true));
      head.appendChild(document.createTextNode(' ' + part.meaning));
      box.appendChild(head);
      if (!part.pieces.length && !part.note) return;
      var how = line('part-how', '');
      part.pieces.forEach(function (piece, i) {
        if (i) how.appendChild(document.createTextNode(' + '));
        how.appendChild(span('part-form', piece.form, true));
        how.appendChild(document.createTextNode(' ' + piece.gloss));
      });
      if (part.note) how.appendChild(document.createTextNode((part.pieces.length ? '. ' : '') + part.note));
      box.appendChild(how);
    });
    return box;
  }

  // For Practice: folded, so the button below stays in reach.
  function addFoldedBreakdown(box, card) {
    var list = breakdownList(card);
    if (!list) return;
    var fold = document.createElement('details');
    fold.className = 'fold';
    fold.appendChild(document.createElement('summary')).textContent = 'Part by part';
    fold.appendChild(list);
    box.appendChild(fold);
  }

  /* ---------- scheduling ---------- */

  // Extras that are switched off are paused: no new cards and no reviews, but progress is kept.
  function isActive(card) { return !card.optional || !!app.progress.extras[card.unitId]; }

  /* Two directions. A queue holds keys: "u2-01" is Korean to English, "u2-01>ko" is the same card English to Korean.
   * Each direction has its own schedule, in progress.cards and progress.reverse.
   */
  function reverseKey(id) { return id + '>ko'; }
  function isReverse(key) { return key.slice(-3) === '>ko'; }
  function cardId(key) { return key.replace('>ko', ''); }
  function entryFor(key) { return isReverse(key) ? app.progress.reverse[cardId(key)] : app.progress.cards[key]; }

  // Cards marked understandOnly (signs, questions the family will ask, curse words) never come up English to Korean.
  function canReverse(card) { return !card.understandOnly && app.progress.reversePerDay > 0; }

  function startedKeys() {
    return Object.keys(app.progress.cards).concat(Object.keys(app.progress.reverse)
      .filter(function (id) { return canReverse(app.byId[id]); }).map(reverseKey))
      .filter(function (key) { return isActive(app.byId[cardId(key)]); });
  }

  // One direction gives away the other, so English to Korean waits for a day without the Korean to English side.
  function isHeldToday(key, now) {
    var other = isReverse(key) && app.progress.cards[cardId(key)];
    return !!other && (other.card.due.getTime() <= endOfToday(now).getTime() ||
      (!!other.card.last_review && todayKey(other.card.last_review) === todayKey(now)));
  }

  function isDue(key, now) {
    return entryFor(key).card.due.getTime() <= endOfToday(now).getTime() && !isHeldToday(key, now);
  }

  function dueReviewIds(now) {
    return startedKeys().filter(function (key) { return isDue(key, now); }).sort(soonestFirst);
  }

  // Cards ready to start English to Korean: remembered well enough to be past their first same-day steps.
  function readyReverseKeys(cards) {
    var now = new Date();
    return cards.filter(function (c) {
      var entry = app.progress.cards[c.id];
      return entry && entry.card.state === FSRS.State.Review && !app.progress.reverse[c.id] &&
        canReverse(c) && isActive(c) && !isHeldToday(reverseKey(c.id), now);
    }).map(function (c) { return reverseKey(c.id); });
  }

  function unseenIds() {
    return app.cards.filter(function (c) { return isActive(c) && !app.progress.cards[c.id]; }).map(function (c) { return c.id; });
  }

  // Today's new cards: new words, plus known ones starting English to Korean. The second kind keeps its share
  // even when extra new words were added today, or it would never catch up.
  function newIds() {
    var room = newAllowance();
    return mixNew(room, Math.min(NEW_PER_DAY, Math.max(0, app.progress.reversePerDay - dailyState().reverseCount)),
      readyReverseKeys(app.cards), pickNew);
  }

  // Fill room with up to share of the reverse keys and the rest from pick(count), or more reverse keys if pick runs out.
  function mixNew(room, share, reverse, pick) {
    var count = Math.min(share, reverse.length);
    var fresh = pick(Math.max(0, room - count));
    var turned = reverse.slice(0, Math.max(count, room - fresh.length));
    var out = [];
    for (var i = 0; i < Math.max(fresh.length, turned.length); i++) {
      if (fresh[i]) out.push(fresh[i]);
      if (turned[i]) out.push(turned[i]);
    }
    return out;
  }

  // New words: the core course, with up to 3 from extras mixed in while core cards remain.
  // keep(id), if given, narrows which unseen cards may be picked.
  function pickNew(room, keep) {
    var ids = unseenIds().filter(function (id) { return !keep || keep(id); });
    var extra = ids.filter(function (id) { return app.byId[id].optional; });
    var core = ids.filter(function (id) { return !app.byId[id].optional; });
    var fromExtra = extra.slice(0, Math.max(Math.min(3, room), room - core.length));
    return core.slice(0, room - fromExtra.length).concat(fromExtra);
  }

  function newAllowance() {
    return Math.max(0, NEW_PER_DAY - dailyState().newCount);
  }

  // Ratings preview: what each button would schedule, computed from the card's current state.
  function previewFor(key, now) {
    var entry = entryFor(key);
    var base = entry ? entry.card : FSRS.createEmptyCard(now);
    return scheduler.repeat(base, now);
  }

  function todayIds() { return dueReviewIds(new Date()).concat(newIds()); }

  function soonestFirst(a, b) { return entryFor(a).card.due - entryFor(b).card.due; }

  // Early reviews, soonest first, never both directions of one card.
  function earlyKeys(keys) {
    var used = {};
    return keys.slice().sort(soonestFirst).filter(function (key) {
      var id = cardId(key), first = !used[id];
      used[id] = true;
      return first;
    }).slice(0, NEW_PER_DAY);
  }

  // Beyond today's plan: more new cards, or the reviews coming up soonest once none are left.
  function moreIds() {
    var fresh = mixNew(NEW_PER_DAY, app.progress.reversePerDay, readyReverseKeys(app.cards), pickNew);
    return fresh.length ? fresh : earlyKeys(startedKeys());
  }

  // One section: its due cards, then its new ones, or early reviews if it has neither.
  function unitIds(unit) {
    var now = new Date();
    var started = startedKeys().filter(function (key) { return app.byId[cardId(key)].unitId === unit.id; });
    var due = started.filter(function (key) { return isDue(key, now); }).sort(soonestFirst).slice(0, NEW_PER_DAY);
    var fresh = unit.cards.map(function (c) { return c.id; }).filter(function (id) { return !app.progress.cards[id]; });
    var queue = due.concat(mixNew(NEW_PER_DAY - due.length, app.progress.reversePerDay, readyReverseKeys(unit.cards),
      function (count) { return fresh.slice(0, count); }).slice(0, NEW_PER_DAY - due.length));
    return queue.length ? queue : earlyKeys(started);
  }

  function startSession(ids, unit) {
    app.session = ids.length ? { queue: ids, revealed: false, unit: unit || null, added: 0 } : null;
    renderReview();
  }

  // New cards that could join the round in progress: from its own section first, then the rest of the course.
  function addableIds() {
    var sess = app.session;
    function waiting(id) { return sess.queue.indexOf(id) < 0; }
    var own = !sess.unit ? [] : sess.unit.cards.map(function (c) { return c.id; })
      .filter(function (id) { return !app.progress.cards[id] && waiting(id); }).slice(0, ADD_CARDS);
    return own.concat(pickNew(ADD_CARDS - own.length, function (id) { return waiting(id) && own.indexOf(id) < 0; }));
  }

  function addCards() {
    var ids = addableIds();
    app.session.queue = app.session.queue.concat(ids);
    app.session.added = ids.length;
    renderReview();
  }

  function startToday() {
    var ids = todayIds();
    startSession(ids.length ? ids : moreIds());
  }

  function startUnit(unit) {
    if (unit.optional && !app.progress.extras[unit.id]) {
      app.progress.extras[unit.id] = true; // so its cards come back for review
      saveProgress();
      preloadClips();
    }
    startSession(unitIds(unit), unit);
    showView('view-review');
  }

  function moreLabel() {
    var keys = moreIds();
    return 'Keep going: ' + keys.length + (keys.some(function (k) { return !entryFor(k); }) ? ' more new card' : ' early review') +
      (keys.length === 1 ? '' : 's');
  }

  function rate(rating) {
    var sess = app.session;
    if (!sess || sess.queue.length === 0 || !sess.revealed) return;
    var key = sess.queue[0];
    var now = new Date();
    var existing = entryFor(key);
    var next = previewFor(key, now)[rating].card;

    app.progress[isReverse(key) ? 'reverse' : 'cards'][cardId(key)] = {
      card: next,
      reviews: (existing ? existing.reviews : 0) + 1,
      lastRating: RATING_NAMES[rating],
      lastReview: now.toISOString()
    };
    if (!existing) {
      dailyState().newCount += 1;
      if (isReverse(key)) dailyState().reverseCount += 1;
    }
    app.progress.days[todayKey()] = true;

    sess.queue.shift();
    if (rating === 1) sess.queue.push(key); // "Again" comes back later in this session
    sess.revealed = false;
    sess.added = 0;
    saveProgress();
    renderReview();
    renderStats();
  }

  /* ---------- rendering: review ---------- */

  function renderReview() {
    closeTip();
    var now = new Date();
    var dueCount = dueReviewIds(now).length;
    var fresh = newIds(), newCount = fresh.length;
    var turned = fresh.filter(isReverse).length, words = newCount - turned;
    var start = $('#review-start');
    var sessionBox = $('#review-session');
    var doneBox = $('#review-done');
    $('#review-pick').hidden = $('#review-direction').hidden = !!(app.session && app.session.queue.length);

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
      'Today: ' + dueCount + ' review' + (dueCount === 1 ? '' : 's') + ', ' + words + ' new card' + (words === 1 ? '' : 's') +
      (turned ? ', and ' + turned + ' known card' + (turned === 1 ? '' : 's') + ' to say from English' : '') + '.');
    $('#reverse-share').value = String(app.progress.reversePerDay);
    fillSections($('#review-section'), 'Choose a section', function (unit) {
      var fresh = unit.cards.filter(function (c) { return !app.progress.cards[c.id]; }).length;
      return fresh ? fresh + ' new' : 'all started';
    });
    $('#study-section').disabled = !$('#review-section').value;
    $('#start-btn').textContent = dueCount + newCount === 0 ? moreLabel() : 'Start review';

    var studying = startedKeys();
    if (studying.length > 0 && dueCount + newCount === 0) {
      var tomorrow = endOfToday(now).getTime() + 1; // anything still due today is being held until then
      var nextDue = new Date(Math.min.apply(null, studying.map(function (key) {
        return Math.max(tomorrow, entryFor(key).card.due.getTime());
      })));
      doneBox.hidden = false;
      setText('#next-due', 'Next review due: ' + formatDateTime(nextDue) + '. You can keep going now, or pick a section in Lessons.');
    } else {
      doneBox.hidden = true;
    }
  }

  // Fill a section menu, keeping its choice. describe(unit) returns the count text, or '' if it can't be used here.
  function fillSections(select, firstLabel, describe) {
    var chosen = select.value;
    select.innerHTML = '';
    if (firstLabel) select.appendChild(new Option(firstLabel, ''));
    ['Main course', 'Extras'].forEach(function (label, i) {
      var group = document.createElement('optgroup');
      group.label = label;
      app.units.filter(function (u) { return u.optional === !!i; }).forEach(function (u) {
        var text = describe(u);
        var option = new Option(u.title + ' (' + (text || 'no typing, see Lessons') + ')', u.id);
        option.disabled = !text;
        group.appendChild(option);
      });
      select.appendChild(group);
    });
    select.value = chosen;
  }

  function unitById(id) { return app.units.filter(function (u) { return u.id === id; })[0]; }

  // How polite an English to Korean answer should be, since the English alone can't show it.
  function toneOf(card) {
    var m = /^(very formal|formal|polite with honorific|polite|casual)/i.exec(card.level);
    var tone = m ? m[1].toLowerCase() : '';
    return tone === 'polite with honorific' ? 'respectful' : tone;
  }

  function renderCard(now) {
    var sess = app.session;
    var key = sess.queue[0], reverse = isReverse(key);
    var card = app.byId[cardId(key)];
    var seen = entryFor(key);
    var korean = reverse ? card.speak : card.korean; // speak has the pattern cards' blanks filled in

    [false, true].forEach(function (slow) { loadClip(clipName(card, slow)).catch(function () { /* retried on tap */ }); });
    setText('#session-left', sess.queue.length + ' left' + (seen ? '' : reverse ? ' · new from English' : ' · new'));
    setText('#card-unit', (card.optional ? 'Extra' : 'Unit ' + card.unitNumber) + ' · ' + card.unitTitle);
    closeTip();
    // English to Korean: nothing that shows or plays the Korean until the answer is out.
    var tone = toneOf(card), hideKorean = reverse && !sess.revealed;
    setText('#card-task', reverse ? 'Say this in Korean' + (tone ? ' (' + tone + ')' : '') : 'What does this mean?');
    setText('#card-prompt', reverse ? card.practice || card.english : '');
    $('#card-prompt').hidden = !reverse;
    $('#card-korean').hidden = hideKorean;
    $('#card-audio').hidden = hideKorean;
    // Tapping a part shows its meaning, so parts are tappable only after the answer is.
    if (sess.revealed) fillTappable($('#card-korean'), korean, card);
    else setText('#card-korean', hideKorean ? '' : korean);
    var also = reverse && sess.revealed && card.accept ? card.accept.join(', ') : '';
    $('#card-also').hidden = !also;
    setText('#card-also', also ? 'Also right: ' + also : '');
    var parts = $('#card-parts'), list = sess.revealed && breakdownList(card);
    parts.innerHTML = '';
    if (list) parts.appendChild(list);
    setText('#card-roman', !reverse ? card.roman : hideKorean ? '' :
      card.roman.indexOf('___') < 0 ? card.roman : 'Pattern: ' + card.korean);
    setText('#card-english', card.english);
    $('#card-english').hidden = reverse && !card.practice; // already on the front
    setText('#card-level', card.level);
    var note = $('#card-note');
    note.textContent = card.note || '';
    note.hidden = !card.note;

    $('#card-back').hidden = !sess.revealed;
    $('#reveal-btn').hidden = sess.revealed;
    $('#rate-row').hidden = !sess.revealed;
    var more = addableIds().length;
    $('#add-cards').hidden = !more;
    setText('#add-cards', '+ Add ' + more + ' new card' + (more === 1 ? '' : 's'));
    setText('#add-note', sess.added ? 'Added ' + sess.added + ' to the end of this round.' : '');

    if (sess.revealed) {
      var record = previewFor(key, now);
      $$('.rate-btn').forEach(function (btn) {
        var r = Number(btn.getAttribute('data-rating'));
        var wait = record[r].card.due - now;
        btn.querySelector('small').textContent = formatWait(wait);
      });
    }
  }

  /* ---------- rendering: home ---------- */

  // One point each: seen, remembered (expected to stick for 5+ days), produced from English in Practice or Review.
  // Cards marked noType (sound drills, curse words) are never typed, so they only have the first two.
  function cardPoints(id) {
    var entry = app.progress.cards[id];
    var noType = app.byId[id].noType;
    var got = (entry ? 1 : 0) + (entry && entry.card.stability >= 5 ? 1 : 0) +
      (!noType && (app.progress.produced[id] || saidFromEnglish(id)) ? 1 : 0);
    return { got: got, max: noType ? 2 : 3 };
  }

  function saidFromEnglish(id) {
    var entry = app.progress.reverse[id];
    return !!entry && entry.lastRating !== 'Again';
  }

  function goalState(goal) {
    var got = 0, max = 0;
    goal.cards.forEach(function (id) { var p = cardPoints(id); got += p.got; max += p.max; });
    return { got: got, max: max, pct: Math.round(100 * got / max) };
  }

  function daysToTrip() {
    var t = app.progress.tripDate.split('-').map(Number);
    var now = new Date();
    return Math.round((Date.UTC(t[0], t[1] - 1, t[2]) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  }

  function renderHome() {
    var days = daysToTrip();
    setText('#trip-days', days > 1 ? days + ' days until Korea' : days === 1 ? 'Korea is tomorrow!' :
      days === 0 ? 'Today’s the day!' : 'Hope the trip was great');
    $('#trip-date').value = app.progress.tripDate;

    var states = app.goals.map(goalState);
    var ready = app.goals.filter(function (g, i) { return states[i].pct === 100; });
    var open = app.goals.map(function (g, i) { return { g: g, s: states[i] }; })
      .filter(function (x) { return x.s.pct < 100; });
    // Closest to done first; with nothing started this is simply the first goal.
    var next = open.slice().sort(function (a, b) { return b.s.pct - a.s.pct; })[0];
    var line;
    if (!next) line = 'Every skill so far is ready. Keep reviewing so they stay that way.';
    else if (next.s.got === 0) line = 'First goal: ' + next.g.title.toLowerCase() + '.';
    else line = (ready.length ? ready.length + ' of ' + app.goals.length + ' skills ready. ' : '') +
      'Closest next: ' + next.g.title.toLowerCase() + ' (' + next.s.pct + '%).';
    setText('#can-do', line);

    var now = new Date();
    var due = dueReviewIds(now).length, fresh = newIds().length;
    var btn = $('#home-review');
    btn.textContent = app.session ? 'Continue review (' + app.session.queue.length + ' left)' :
      due + fresh === 0 ? moreLabel() : 'Start today’s ' + (due + fresh) + ' card' + (due + fresh === 1 ? '' : 's');

    var studied = 0;
    for (var i = 0; i < 7; i++) {
      if (app.progress.days[todayKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i))]) studied++;
    }
    setText('#week', studied ? 'You studied on ' + studied + ' of the last 7 days.' : 'A few minutes on the train counts.');

    var box = $('#goals');
    box.innerHTML = '';
    app.goals.forEach(function (g, i) {
      var s = states[i];
      var el = document.createElement('div');
      el.className = 'goal' + (s.pct === 100 ? ' ready' : '');
      var top = document.createElement('div');
      top.className = 'goal-top';
      top.appendChild(document.createTextNode(g.title));
      var label = document.createElement('span');
      label.textContent = s.pct === 100 ? 'Ready' : s.got ? s.pct + '%' : 'Not started';
      top.appendChild(label);
      var bar = document.createElement('div');
      bar.className = 'bar';
      var fill = document.createElement('i');
      fill.style.width = s.pct + '%';
      bar.appendChild(fill);
      el.appendChild(top);
      el.appendChild(bar);
      box.appendChild(el);
    });
  }

  function renderExtras() {
    var box = $('#extras');
    box.innerHTML = '';
    var picked = app.units.filter(function (u) {
      return u.optional && (app.progress.extras[u.id] || u.cards.some(function (c) { return app.progress.cards[c.id]; }));
    });
    if (!picked.length) box.appendChild(line('muted', 'None added yet.'));
    picked.forEach(function (u) {
      var on = !!app.progress.extras[u.id];
      var started = u.cards.filter(function (c) { return app.progress.cards[c.id]; }).length;
      var el = document.createElement('div');
      el.className = 'goal extra';
      var text = document.createElement('div');
      var title = document.createElement('strong');
      title.textContent = u.title;
      text.appendChild(title);
      text.appendChild(line('muted', u.blurb));
      text.appendChild(line('muted', started ? started + ' of ' + u.cards.length + ' started' : u.cards.length + ' cards'));
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = on ? 'ghost' : 'primary';
      btn.textContent = on ? 'Pause' : started ? 'Resume' : 'Add';
      btn.setAttribute('aria-label', btn.textContent + ' ' + u.title);
      btn.addEventListener('click', function () {
        if (on) delete app.progress.extras[u.id]; else app.progress.extras[u.id] = true;
        app.session = null; // rebuild today's queue with or without these cards
        saveProgress();
        preloadClips();
        renderAll();
      });
      el.appendChild(text);
      el.appendChild(btn);
      box.appendChild(el);
    });
  }

  /* ---------- practice: typing and arranging ---------- */

  var PRACTICE_LENGTH = 8;
  var MIN_FRESH = 3, MAX_FRESH = 5; // new words per practice round
  var KEY_ROWS = ['ㅂㅈㄷㄱㅅㅛㅕㅑㅐㅔ', 'ㅁㄴㅇㄹㅎㅗㅓㅏㅣ', 'ㅋㅌㅊㅍㅠㅜㅡ'];
  var SHIFTED = { 'ㅂ': 'ㅃ', 'ㅈ': 'ㅉ', 'ㄷ': 'ㄸ', 'ㄱ': 'ㄲ', 'ㅅ': 'ㅆ', 'ㅐ': 'ㅒ', 'ㅔ': 'ㅖ' };
  var shift = false;

  // Words met before, in Review or in Practice.
  function isMet(id) { return !!(app.progress.cards[id] || app.progress.produced[id]); }

  // The words the chosen source offers: known ones, and new ones in course order.
  function practicePool(mode) {
    var from = app.practiceFrom, unit = unitById(from);
    function fits(c) { return !c.noType && (mode !== 'build' || Hangul.words(c.speak).length > 1); }
    var cards = (unit ? unit.cards : app.cards.filter(isActive)).filter(fits);
    return {
      known: cards.filter(function (c) { return isMet(c.id); }),
      fresh: unit ? cards.filter(function (c) { return !isMet(c.id); }) : from === 'mine' ? [] :
        pickNew(MAX_FRESH, function (id) { return fits(app.byId[id]) && !isMet(id); }).map(function (id) { return app.byId[id]; })
    };
  }

  // A full round if possible: always some new words, more of them while few are known.
  function practiceRound(mode) {
    var pool = practicePool(mode);
    var fresh = pool.fresh.slice(0, Math.min(MAX_FRESH, Math.max(MIN_FRESH, PRACTICE_LENGTH - pool.known.length)));
    // Least-produced first, so practice moves the goals forward.
    var known = Hangul.shuffle(pool.known)
      .sort(function (a, b) { return (app.progress.produced[a.id] || 0) - (app.progress.produced[b.id] || 0); })
      .slice(0, PRACTICE_LENGTH - fresh.length);
    return { known: known, fresh: fresh };
  }

  function startPractice(mode) {
    var round = practiceRound(mode);
    var cards = Hangul.shuffle(round.known.concat(round.fresh));
    if (!cards.length) return;
    var fresh = {};
    round.fresh.forEach(function (c) { fresh[c.id] = true; });
    app.practice = { mode: mode, total: cards.length, right: 0, queue: cards, fresh: fresh, met: {} };
    cards.forEach(function (c) { loadClip(clipName(c, false)).catch(function () { /* retried on tap */ }); });
    nextQuestion();
  }

  // A new word is shown first, then tested after a couple of others.
  function showIntro(card) {
    setText('#practice-task', 'New: listen, then say it out loud');
    var box = $('#practice-intro');
    box.innerHTML = '';
    var kr = line('kr', '');
    kr.lang = 'ko';
    fillTappable(kr, card.speak, card); // the meaning is already on screen here
    box.appendChild(kr);
    box.appendChild(line('roman', card.roman.indexOf('___') < 0 ? card.roman : 'Pattern: ' + card.korean));
    var row = document.createElement('div');
    row.className = 'row';
    row.appendChild(speakButton(card, true, '▶ Slow'));
    row.appendChild(speakButton(card, false, '▶ Speak'));
    box.appendChild(row);
    if (card.note) box.appendChild(line('note', card.note));
    box.appendChild(line('level', card.level));
    addFoldedBreakdown(box, card);
  }

  function finishIntro() {
    var p = app.practice, card = p.queue.shift();
    p.met[card.id] = true;
    p.queue.splice(2, 0, card);
    nextQuestion();
  }

  function nextQuestion() {
    var p = app.practice;
    var card = p.queue[0];
    p.answered = false;
    p.kind = null;
    p.intro = !!card && !!p.fresh[card.id] && !p.met[card.id];
    if (card && !p.intro) {
      var parts = Hangul.words(card.speak);
      p.kind = p.mode === 'type' || parts.length < 2 ? 'type' :
        p.mode === 'build' || p.fresh[card.id] || Math.random() < 0.5 ? 'build' : 'type'; // new phrases start easier
      p.picked = [];
      if (p.kind === 'build') {
        var others = [];
        app.cards.forEach(function (c) {
          if (c.noType || c.id === card.id || (card.accept || []).indexOf(c.speak) >= 0) return;
          Hangul.words(c.speak).forEach(function (w) {
            if (parts.indexOf(w) < 0 && others.indexOf(w) < 0) others.push(w);
          });
        });
        p.tiles = Hangul.shuffle(parts.concat(Hangul.shuffle(others).slice(0, 3)));
      }
      $('#type-input').value = '';
      shift = false;
    }
    renderPractice();
    window.scrollTo(0, 0);
    if (p.intro) playCard(card, false);
    if (p.kind === 'type' && !app.progress.appKeyboard) $('#type-input').focus();
  }

  function renderPracticeStart() {
    var select = $('#practice-from');
    fillSections(select, '', function (unit) {
      var words = unit.cards.filter(function (c) { return !c.noType; });
      var fresh = words.filter(function (c) { return !isMet(c.id); }).length;
      return words.length ? words.length + (fresh ? ', ' + fresh + ' new' : ', none new') : '';
    });
    var mine = app.cards.filter(function (c) { return !c.noType && isActive(c) && isMet(c.id); }).length;
    var only = new Option('Only my words (' + mine + ')', 'mine');
    only.disabled = !mine;
    select.insertBefore(only, select.firstChild);
    select.insertBefore(new Option('My words, plus new ones', 'new'), only);
    if (app.practiceFrom === 'mine' && !mine) app.practiceFrom = 'new';
    select.value = app.practiceFrom;

    var round = practiceRound('mixed'), fresh = round.fresh.length, known = round.known.length;
    setText('#practice-info', 'Next round: ' + [known ? known + ' you’ve met' : '', fresh ? fresh + ' new' : ''].filter(Boolean).join(' and ') + '.' +
      (fresh ? ' You’ll see each new one before you’re asked for it.' : ''));
    $$('[data-practice]').forEach(function (b) {
      var r = practiceRound(b.getAttribute('data-practice'));
      b.disabled = !(r.known.length + r.fresh.length);
    });
    $('#no-build').hidden = !$('[data-practice="build"]').disabled;
  }

  function renderPractice() {
    closeTip();
    var p = app.practice;
    var card = p && p.queue[0];
    $('#practice-start').hidden = !!p;
    $('#practice-session').hidden = !card;
    $('#practice-done').hidden = !p || !!card;
    if (!p) {
      renderPracticeStart();
      return;
    }
    if (!card) {
      setText('#practice-score', p.right + ' of ' + p.total + ' right the first time.');
      var learned = Object.keys(p.met).length;
      $('#practice-learned').hidden = !learned;
      setText('#practice-learned', 'You met ' + learned + ' new word' + (learned === 1 ? '' : 's') +
        '. Practice doesn’t add reviews. ' + (Object.keys(p.met).every(function (id) { return isActive(app.byId[id]); }) ?
        'They’ll still come up as new cards in Review.' : 'To review them too, pick their section in Review.'));
      return;
    }
    var typing = p.kind === 'type';
    setText('#practice-left', p.queue.length + ' left');
    $('#practice-intro').hidden = !p.intro;
    setText('#practice-prompt', card.practice || card.english);
    if (p.intro) {
      showIntro(card);
      ['#type-area', '#build-area', '#practice-skip', '#practice-result'].forEach(function (sel) { $(sel).hidden = true; });
      setText('#practice-check', 'Got it');
      return;
    }
    setText('#practice-task', typing ? 'Type this in Korean' : 'Tap the words in order');
    $('#type-area').hidden = !typing;
    $('#build-area').hidden = typing;
    $('#practice-skip').hidden = p.answered;
    $('#practice-check').textContent = p.answered ? 'Next' : 'Check';
    if (!p.answered) $('#practice-result').hidden = true;
    if (typing) {
      var input = $('#type-input'), own = app.progress.appKeyboard;
      $('#kbd-toggle').checked = own;
      input.readOnly = p.answered || own;           // read-only keeps the phone's keyboard closed
      input.inputMode = own ? 'none' : 'text';
      $('#kbd').hidden = !own || p.answered;
      renderKeyboard();
    } else {
      renderTiles();
    }
  }

  function renderTiles() {
    var p = app.practice;
    function fill(box, list, onTap) {
      box.innerHTML = '';
      list.forEach(function (i) {
        var b = document.createElement('button');
        b.type = 'button';
        b.lang = 'ko';
        b.textContent = p.tiles[i];
        b.disabled = p.answered;
        b.addEventListener('click', function () { onTap(i); renderTiles(); });
        box.appendChild(b);
      });
    }
    fill($('#build-answer'), p.picked, function (i) { p.picked.splice(p.picked.indexOf(i), 1); });
    fill($('#build-bank'), p.tiles.map(function (w, i) { return i; })
      .filter(function (i) { return p.picked.indexOf(i) < 0; }), function (i) { p.picked.push(i); });
  }

  function renderKeyboard() {
    var box = $('#kbd');
    box.innerHTML = '';
    function key(label, cls, name, onTap) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.className = cls;
      if (name) b.setAttribute('aria-label', name);
      b.addEventListener('click', onTap);
      return b;
    }
    KEY_ROWS.forEach(function (row, r) {
      var el = document.createElement('div');
      if (r === 2) {
        var s = key('⇧', 'wide' + (shift ? ' on' : ''), 'Shift', function () { shift = !shift; renderKeyboard(); });
        s.setAttribute('aria-pressed', String(shift));
        el.appendChild(s);
      }
      row.split('').forEach(function (k) {
        var ch = shift && SHIFTED[k] || k;
        el.appendChild(key(ch, '', '', function () { press(ch); }));
      });
      if (r === 2) el.appendChild(key('⌫', 'wide', 'Delete', function () { press(null); }));
      box.appendChild(el);
    });
    var last = document.createElement('div');
    last.appendChild(key('space', 'space', 'Space', function () { press(' '); }));
    box.appendChild(last);
  }

  function press(k) {
    var input = $('#type-input');
    var keys = Hangul.decompose(input.value);
    if (k === null) keys.pop(); else keys.push(k);
    input.value = Hangul.compose(keys);
    if (shift) { shift = false; renderKeyboard(); }
  }

  function checkAnswer(giveUp) {
    var p = app.practice, card = p.queue[0];
    if (p.intro) { finishIntro(); return; }
    if (p.answered) {
      p.queue.shift();
      if (!p.lastOk) p.queue.push(card);
      nextQuestion();
      return;
    }
    var given = p.kind === 'type' ? $('#type-input').value :
      p.picked.map(function (i) { return p.tiles[i]; }).join(' ');
    if (!giveUp && !Hangul.letters(given)) return;
    var ok = !giveUp && [card.speak].concat(card.accept || []).some(function (a) {
      return Hangul.letters(a) === Hangul.letters(given);
    });
    p.answered = true;
    p.lastOk = ok;
    p.missed = p.missed || {};
    if (ok) {
      if (!p.missed[card.id]) p.right += 1;
      app.progress.produced[card.id] = (app.progress.produced[card.id] || 0) + 1;
    } else {
      p.missed[card.id] = true;
    }
    app.progress.days[todayKey()] = true;
    saveProgress();

    var box = $('#practice-result');
    box.innerHTML = '';
    box.className = 'result tip-host' + (ok ? ' ok' : '');
    box.appendChild(line('verdict', ok ? 'Right!' : giveUp ? 'Here it is. You’ll see it again in a moment.' : 'Not quite. You’ll see it again in a moment.'));
    var kr = line('kr', '');
    kr.lang = 'ko';
    fillTappable(kr, card.speak, card);
    box.appendChild(kr);
    box.appendChild(line('muted', card.roman.indexOf('___') < 0 ? card.roman : 'Pattern: ' + card.korean));
    var row = document.createElement('div');
    row.className = 'row';
    row.appendChild(speakButton(card, true, '▶ Slow'));
    row.appendChild(speakButton(card, false, '▶ Speak'));
    box.appendChild(row);
    addFoldedBreakdown(box, card);
    box.hidden = false;
    renderPractice();
    playCard(card, false);
  }

  function renderThemes() {
    var box = $('#themes'), current = document.documentElement.getAttribute('data-theme'), group = '';
    box.innerHTML = '';
    Object.keys(window.THEMES).forEach(function (id) {
      var t = window.THEMES[id];
      if (t[3] !== group) {
        group = t[3];
        var heading = document.createElement('h3');
        heading.textContent = group;
        box.appendChild(heading);
      }
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('aria-pressed', String(id === current));
      var dot = document.createElement('span');
      dot.className = 'swatch';
      dot.style.background = 'linear-gradient(135deg, ' + t[1] + ' 50%, ' + t[2] + ' 50%)';
      b.appendChild(dot);
      b.appendChild(document.createTextNode(t[0]));
      b.addEventListener('click', function () {
        window.setTheme(id);
        try { localStorage.setItem('korean-theme', id); } catch (e) { /* applies until closed */ }
        renderThemes();
      });
      box.appendChild(b);
    });
  }

  // Pulling past the top shows the header color; pulling past the bottom shows the page color.
  function watchOverscroll() {
    function update() {
      var room = document.documentElement.scrollHeight - window.innerHeight;
      document.documentElement.classList.toggle('low', room > 0 && window.scrollY > room / 2);
    }
    window.addEventListener('scroll', update, { passive: true });
    update();
  }

  function bindPractice() {
    renderThemes();
    watchOverscroll();
    $('#home-review').addEventListener('click', function () {
      if (!app.session) startToday();
      showView('view-review');
    });
    $('#browse').addEventListener('click', function () { showView('view-lessons'); });
    $$('[data-sort]').forEach(function (b) {
      b.addEventListener('click', function () {
        app.librarySort = b.getAttribute('data-sort');
        $$('[data-sort]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
        renderLessons();
      });
    });
    $('#home-practice').addEventListener('click', function () { showView('view-practice'); });
    $('#trip-date').addEventListener('change', function (e) {
      if (!e.target.value) return;
      app.progress.tripDate = e.target.value;
      saveProgress();
      renderHome();
    });
    $$('[data-practice]').forEach(function (b) {
      b.addEventListener('click', function () { startPractice(b.getAttribute('data-practice')); });
    });
    $('#practice-check').addEventListener('click', function () { checkAnswer(false); });
    $('#practice-skip').addEventListener('click', function () { checkAnswer(true); });
    $('#practice-exit').addEventListener('click', function () { app.practice = null; renderPractice(); });
    $('#practice-again').addEventListener('click', function () { startPractice(app.practice.mode); });
    $('#kbd-toggle').addEventListener('change', function (e) {
      app.progress.appKeyboard = e.target.checked;
      saveProgress();
      renderPractice();
      if (!e.target.checked) $('#type-input').focus();
    });
    $('#type-input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); checkAnswer(false); }
    });
  }

  /* ---------- rendering: lessons ---------- */

  function statusFor(id, now) {
    var entry = app.progress.cards[id];
    if (!entry) return { label: 'New', cls: 'new' };
    if (entry.card.due.getTime() <= endOfToday(now).getTime()) return { label: 'Due', cls: 'due' };
    return { label: 'Next ' + formatDateTime(entry.card.due), cls: 'scheduled' };
  }

  function reverseStatus(card, now) {
    var entry = app.progress.reverse[card.id];
    return 'English to Korean: ' + (card.understandOnly ? 'never, you only need to understand this one.' :
      !app.progress.reversePerDay ? 'turned off in Review.' :
        !entry ? 'starts in Review once you’ve remembered this card.' :
          entry.card.due.getTime() <= endOfToday(now).getTime() ? 'due.' : 'next ' + formatDateTime(entry.card.due) + '.');
  }

  var USE_NAMES = { 1: 'Essential', 2: 'Useful', 3: 'Just for fun' };
  var DIFFICULTY_NAMES = { 1: 'Easy', 2: 'Medium', 3: 'Harder' };

  function sortedUnits() {
    var first = app.librarySort, second = first === 'use' ? 'difficulty' : 'use';
    return app.units.slice().sort(function (a, b) {
      if (first === 'use' && a.use === b.use && a.optional !== b.optional) return a.optional - b.optional;
      return a[first] - b[first] || a.optional - b.optional || (a.optional ? a[second] - b[second] : 0) || a.number - b.number;
    });
  }

  function renderLessons() {
    closeTip();
    var list = $('#unit-list');
    list.innerHTML = '';
    var now = new Date();
    var lastGroup = 0;
    sortedUnits().forEach(function (unit) {
      var group = unit[app.librarySort];
      if (group !== lastGroup) {
        lastGroup = group;
        var h = document.createElement('h3');
        h.textContent = (app.librarySort === 'use' ? USE_NAMES : DIFFICULTY_NAMES)[group];
        list.appendChild(h);
      }
      var details = document.createElement('details');
      details.className = 'unit';
      details.open = !!app.openUnits[unit.id];
      details.addEventListener('toggle', function () { app.openUnits[unit.id] = details.open; });
      var summary = document.createElement('summary');
      var name = document.createElement('span');
      name.className = 'unit-name';
      name.textContent = unit.title;
      summary.appendChild(name);
      var started = unit.cards.filter(function (c) { return app.progress.cards[c.id]; }).length;
      [unit.optional ? 'Extra' : 'Unit ' + unit.number,
        app.librarySort === 'use' ? DIFFICULTY_NAMES[unit.difficulty] : USE_NAMES[unit.use],
        started ? started + ' of ' + unit.cards.length + ' started' : unit.cards.length + ' cards'
      ].forEach(function (t) {
        var tag = document.createElement('span');
        tag.className = 'tag';
        tag.textContent = t;
        summary.appendChild(tag);
      });
      details.appendChild(summary);
      var study = document.createElement('button');
      study.type = 'button';
      study.className = 'primary study-unit';
      study.textContent = 'Study this section';
      study.addEventListener('click', function () { startUnit(unit); });
      details.appendChild(study);
      var blurb = line('muted unit-blurb', unit.blurb);
      details.insertBefore(blurb, study);

      unit.cards.forEach(function (card) {
        var wrap = document.createElement('div');
        var isOpen = app.openCardId === card.id;
        wrap.className = 'lesson-card tip-host' + (isOpen ? ' open' : '');

        // An open card's Korean has tappable parts, which can't sit inside a button, so its English is the button.
        var head = document.createElement(isOpen ? 'div' : 'button');
        if (!isOpen) head.type = 'button';
        head.className = 'lesson-head';
        head.setAttribute('data-card', card.id);
        var kr = document.createElement('span');
        kr.className = 'lesson-kr';
        kr.lang = 'ko';
        if (isOpen) fillTappable(kr, card.korean, card);
        else kr.textContent = card.korean;
        var en = document.createElement(isOpen ? 'button' : 'span');
        if (isOpen) { en.type = 'button'; en.setAttribute('aria-expanded', 'true'); }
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

        if (isOpen) {
          var body = document.createElement('div');
          body.className = 'lesson-body';
          body.appendChild(line('roman', card.roman));
          body.appendChild(line('english', card.english));
          body.appendChild(line('level', card.level));
          if (card.note) body.appendChild(line('note', card.note));
          var parts = breakdownList(card);
          if (parts) body.appendChild(parts);
          var row = document.createElement('div');
          row.className = 'row';
          row.appendChild(speakButton(card, true, '▶ Slow'));
          row.appendChild(speakButton(card, false, '▶ Speak'));
          body.appendChild(row);
          body.appendChild(line('muted', reverseStatus(card, now)));
          wrap.appendChild(body);
        }
        details.appendChild(wrap);
      });
      list.appendChild(details);
    });
  }

  function line(cls, text) {
    var p = document.createElement('p');
    p.className = cls;
    p.textContent = text;
    return p;
  }

  function speakButton(card, slow, label) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'ghost speak';
    b.textContent = label;
    b.addEventListener('click', function () { playCard(card, slow); });
    return b;
  }

  /* ---------- rendering: progress ---------- */

  function renderStats() {
    var now = new Date();
    var seen = Object.keys(app.progress.cards).length;
    var turned = Object.keys(app.progress.reverse).length;
    var reviewsTotal = [app.progress.cards, app.progress.reverse].reduce(function (sum, set) {
      return Object.keys(set).reduce(function (n, id) { return n + set[id].reviews; }, sum);
    }, 0);
    var stats = [
      ['Cards in your course', app.cards.filter(isActive).length],
      ['Cards started', seen],
      ['Started English to Korean', turned],
      ['Due today (review)', dueReviewIds(now).length],
      ['New cards left today', newIds().length],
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
    var name = 'korean-phase1-progress-' + todayKey() + '.json';

    // A download link in an iPhone home screen app opens a page with no way back, so use the share sheet there.
    var installed = navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
    var file = installed && typeof File === 'function' ? new File([blob], name, { type: 'application/json' }) : null;
    if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
      navigator.share({ files: [file] }).then(function () {
        setText('#progress-msg', 'Exported ' + name + '. If you chose Save to Files, check that it is there before you delete anything.');
      }, function (err) {
        setText('#progress-msg', err && err.name === 'AbortError' ? 'Export cancelled. Nothing was saved.' :
          'Export did not work (' + (err && err.message) + '). Nothing was saved.');
      });
      return;
    }

    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 60000); // the phone may still be asking where to save it
    setText('#progress-msg', 'Export started. Check that ' + name + ' is in Files or Downloads before you delete anything.');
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
      app.practice = null;
      renderAll();
      setText('#progress-msg', 'Imported progress from ' + file.name + '.');
    };
    reader.readAsText(file);
  }

  function renderAll() {
    renderHome();
    renderExtras();
    renderPractice();
    renderReview();
    renderLessons();
    renderStats();
  }

  /* ---------- navigation and events ---------- */

  function showView(id) {
    closeTip();
    $$('.view').forEach(function (v) { v.classList.toggle('active', v.id === id); });
    $$('.tab').forEach(function (t) { t.classList.toggle('active', t.getAttribute('data-view') === id); });
    window.scrollTo(0, 0);
    if (id === 'view-home') { renderHome(); renderExtras(); }
    if (id === 'view-practice') renderPractice();
    if (id === 'view-review') renderReview();
    if (id === 'view-lessons') renderLessons();
    if (id === 'view-progress') renderStats();
  }

  function bindEvents() {
    $$('.tab').forEach(function (t) {
      t.addEventListener('click', function () { showView(t.getAttribute('data-view')); });
    });

    // pointerdown, because iPhones don't send a click for taps on plain parts of the page.
    document.addEventListener('pointerdown', function (e) {
      if (!e.target.closest('.tip, .word')) closeTip();
    });
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') closeTip(); });

    bindPractice();
    $('#start-btn').addEventListener('click', startToday);
    $('#reverse-share').addEventListener('change', function () {
      app.progress.reversePerDay = Number(this.value);
      saveProgress();
      renderReview();
    });
    $('#add-cards').addEventListener('click', addCards);
    $('#review-section').addEventListener('change', function () { $('#study-section').disabled = !this.value; });
    $('#study-section').addEventListener('click', function () {
      var unit = unitById($('#review-section').value);
      if (unit) startUnit(unit);
    });
    $('#practice-from').addEventListener('change', function () { app.practiceFrom = this.value; renderPractice(); });
    $('#practice-change').addEventListener('click', function () { app.practice = null; renderPractice(); });
    $('#exit-btn').addEventListener('click', function () { app.session = null; renderReview(); });
    $('#reveal-btn').addEventListener('click', function () {
      if (!app.session) return;
      app.session.revealed = true;
      renderCard(new Date());
      var key = app.session.queue[0];
      if (isReverse(key)) playCard(app.byId[cardId(key)], false); // hear it right after saying it
    });
    $$('.rate-btn').forEach(function (btn) {
      btn.addEventListener('click', function () { rate(Number(btn.getAttribute('data-rating'))); });
    });
    $$('#review-session .speak').forEach(function (btn) {
      btn.addEventListener('click', function () {
        if (!app.session) return;
        var card = app.byId[cardId(app.session.queue[0])];
        playCard(card, btn.getAttribute('data-speed') === 'slow');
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

    var updates = window.AppUpdate;
    var versionText = 'App version ' + updates.version.slice(1) + '.';
    updates.busy = function () {
      return !!((app.session && app.session.queue.length) || (app.practice && app.practice.queue.length));
    };
    setText('#version-line', versionText);
    $('#check-update').addEventListener('click', function () {
      setText('#version-line', versionText + ' Checking…');
      updates.check(true).then(function (result) {
        setText('#version-line', versionText + ' ' + {
          current: 'This is the latest.',
          ready: 'A new version is ready. Tap Refresh at the top.',
          offline: 'You are offline, so it could not check.',
          failed: 'The check did not work. Try again in a minute.'
        }[result]);
      });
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

  function registerServiceWorker() {
    var line = $('#offline-state');
    if (!('serviceWorker' in navigator)) {
      line.textContent = 'Offline status: this browser cannot work offline (no service worker support).';
      return;
    }
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (reg) {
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

    function load(url) {
      return fetch(url, { cache: 'no-cache' }).then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return r.json();
      });
    }

    Promise.all([
      load('data/phase1.json'),
      load('data/breakdowns.json').catch(function () { return breakdowns; }) // cards still work without them
    ])
      .then(function (files) {
        var course = files[0];
        breakdowns = files[1];
        app.units = course.units.map(function (u, i) {
          return { id: u.id, number: i + 1, title: u.title, optional: !!u.optional, difficulty: u.difficulty, use: u.use, blurb: u.blurb, cards: [] };
        });
        app.units.forEach(function (unit, i) {
          course.units[i].cards.forEach(function (c) {
            var card = Object.assign({}, c, {
              unitId: unit.id, unitNumber: unit.number, unitTitle: unit.title, optional: unit.optional
            });
            card.speak = card.speak || card.korean;
            unit.cards.push(card);
            app.cards.push(card);
            app.byId[card.id] = card;
          });
        });

        app.goals = course.goals;
        app.progress = loadProgress(); // runs after app.byId is filled, so unknown card ids are dropped
        bindEvents();
        preloadClips();
        renderAll();
        registerServiceWorker();
        saveAudioOffline();
      })
      .catch(function (err) {
        showError('Could not load the lesson data (' + err.message + '). Open the app once while online.');
        setText('#status-pill', 'Error');
      });
  }

  boot();
})();
