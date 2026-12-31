/* Hangul typing helpers. No DOM access, so this can be tested in Node.
 * A "key" is one jamo as printed on a Korean (dubeolsik) keyboard.
 */
(function (root) {
  'use strict';

  var L = 'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'.split('');
  var V = 'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ'.split('');
  var T = ['', 'ㄱ', 'ㄲ', 'ㄳ', 'ㄴ', 'ㄵ', 'ㄶ', 'ㄷ', 'ㄹ', 'ㄺ', 'ㄻ', 'ㄼ', 'ㄽ', 'ㄾ', 'ㄿ', 'ㅀ',
    'ㅁ', 'ㅂ', 'ㅄ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
  var PAIRS = {
    'ㅗㅏ': 'ㅘ', 'ㅗㅐ': 'ㅙ', 'ㅗㅣ': 'ㅚ', 'ㅜㅓ': 'ㅝ', 'ㅜㅔ': 'ㅞ', 'ㅜㅣ': 'ㅟ', 'ㅡㅣ': 'ㅢ',
    'ㄱㅅ': 'ㄳ', 'ㄴㅈ': 'ㄵ', 'ㄴㅎ': 'ㄶ', 'ㄹㄱ': 'ㄺ', 'ㄹㅁ': 'ㄻ', 'ㄹㅂ': 'ㄼ', 'ㄹㅅ': 'ㄽ',
    'ㄹㅌ': 'ㄾ', 'ㄹㅍ': 'ㄿ', 'ㄹㅎ': 'ㅀ', 'ㅂㅅ': 'ㅄ'
  };
  var SPLIT = {};
  Object.keys(PAIRS).forEach(function (k) { SPLIT[PAIRS[k]] = k.split(''); });

  function isVowel(ch) { return V.indexOf(ch) >= 0; }

  // Text -> list of keys that would type it.
  function decompose(text) {
    var out = [];
    function push(j) { if (j) out.push.apply(out, SPLIT[j] || [j]); }
    text.normalize('NFC').split('').forEach(function (ch) {
      var n = ch.charCodeAt(0) - 0xAC00;
      if (n < 0 || n > 11171) { push(ch); return; }
      push(L[Math.floor(n / 588)]);
      push(V[Math.floor(n % 588 / 28)]);
      push(T[n % 28]);
    });
    return out;
  }

  // List of keys -> text, joining them the way a Korean keyboard does.
  function compose(keys) {
    var out = '', i = 0;
    while (i < keys.length) {
      var k = keys[i], next = keys[i + 1];
      if (L.indexOf(k) < 0 || !next || !isVowel(next)) {
        if (isVowel(k) && PAIRS[k + next]) { out += PAIRS[k + next]; i += 2; } else { out += k; i += 1; }
        continue;
      }
      i += 2;
      var vowel = next, final = '';
      if (PAIRS[vowel + keys[i]]) { vowel = PAIRS[vowel + keys[i]]; i += 1; }
      // A consonant closes this syllable unless a vowel follows it.
      if (keys[i] && T.indexOf(keys[i]) > 0 && !isVowel(keys[i + 1] || '')) {
        final = keys[i]; i += 1;
        if (PAIRS[final + keys[i]] && !isVowel(keys[i + 1] || '')) { final = PAIRS[final + keys[i]]; i += 1; }
      }
      out += String.fromCharCode(0xAC00 + (L.indexOf(k) * 21 + V.indexOf(vowel)) * 28 + T.indexOf(final));
    }
    return out;
  }

  // Compare answers by letters only: spacing and punctuation never make an answer wrong.
  function letters(text) { return text.normalize('NFC').replace(/[^가-힣ㄱ-ㅎㅏ-ㅣ]/g, ''); }

  function words(text) {
    return text.split(/\s+/).map(function (w) { return w.replace(/[?.,!]/g, ''); }).filter(Boolean);
  }

  function shuffle(list) {
    var a = list.slice();
    for (var i = a.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1)), t = a[i];
      a[i] = a[j]; a[j] = t;
    }
    return a;
  }

  var api = { decompose: decompose, compose: compose, letters: letters, words: words, shuffle: shuffle };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Hangul = api;
})(this);
