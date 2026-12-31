// npm test: every phrase of two or more words needs a breakdown that covers exactly its words.
const course = require('./data/phase1.json');
const { pieces, cards } = require('./data/breakdowns.json');
const letters = (s) => s.replace(/[\s?.,!·]/g, '');
const errors = [];
const known = new Set();
course.units.forEach((u) => u.cards.forEach((c) => {
  known.add(c.id);
  const rows = cards[c.id];
  // Unit 1 is sound drills, which have nothing to break down.
  if (!rows) { if (u.id !== 'u1' && /\S\s+\S/.test(c.korean)) errors.push(`${c.id} ${c.korean}: no breakdown`); return; }
  const parts = rows.map((r) => r.split(' | '));
  if (letters(parts.map((p) => p[0]).join('')) !== letters(c.korean)) errors.push(`${c.id} ${c.korean}: breakdown is for different words`);
  parts.forEach((p) => {
    if (!p[1] || p.length > 4) errors.push(`${c.id}: bad row "${p.join(' | ')}"`);
    (p[2] ? p[2].split(' + ') : []).forEach((k) => { if (!pieces[k]) errors.push(`${c.id}: no meaning for piece "${k}"`); });
  });
}));
Object.keys(cards).forEach((id) => { if (!known.has(id)) errors.push(`${id}: breakdown for a card that doesn't exist`); });
if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
console.log(Object.keys(cards).length + ' breakdowns OK');
