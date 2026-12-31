// npm test: the version must match in sw.js and update.js, and every file index.html loads must be precached.
const fs = require('fs');
const sw = fs.readFileSync('sw.js', 'utf8');
const a = (/CACHE_NAME = 'korean-phase1-(v\d+)'/.exec(sw) || [])[1];
const b = (/VERSION = '(v\d+)'/.exec(fs.readFileSync('update.js', 'utf8')) || [])[1];
if (!a || a !== b) { console.error(`Version mismatch: sw.js has ${a}, update.js has ${b}`); process.exit(1); }
const html = fs.readFileSync('index.html', 'utf8');
const missing = [...html.matchAll(/(?:src|href)="([^"#:]+)"/g)].map((m) => m[1]).filter((f) => !sw.includes(`'./${f}'`));
if (missing.length) { console.error('Not precached in sw.js: ' + missing.join(', ')); process.exit(1); }
console.log('Version ' + a + ' OK');
