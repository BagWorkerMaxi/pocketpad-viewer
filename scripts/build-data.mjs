// Turns the raw snapshot (public/data/pockets.json) into the compact file the site loads.
import { readFileSync, writeFileSync } from 'node:fs';
import { toClient } from '../lib/pp.js';
const raw = JSON.parse(readFileSync(new URL('../data/raw.json', import.meta.url)));
const traitNames = [];
const tIdx = (n) => { let k = traitNames.indexOf(n); if (k < 0) { k = traitNames.length; traitNames.push(n); } return k; };
const pockets = raw.pockets.map((p) => {
  const c = toClient(p.id, p);
  if (p.chainOwner) c.o = p.chainOwner; // on-chain ownerOf is authoritative
  c.a = p.meta.attributes.map((a) => [tIdx(a.trait_type), a.value]);
  return c;
});
const out = { generatedAt: raw.generatedAt, collection: raw.collection, stats: raw.stats, traitNames, pockets };
writeFileSync(new URL('../public/data/snapshot.json', import.meta.url), JSON.stringify(out));
console.log('snapshot.json', JSON.stringify(out).length, 'bytes');

// Compact stage/rarity table used by /w/world/<id> Open Graph cards (lib/world-share.js).
// The third value is the spirit Body (empty for seeds and plants). Share cards use it as a
// name fallback, and the table already shipped in lib/world-meta.json stores it that way.
const si = traitNames.indexOf('Stage'), ri = traitNames.indexOf('Plant rarity');
const sri = traitNames.indexOf('Spirit rank'), ti = traitNames.indexOf('Tier'), bi = traitNames.indexOf('Body');
const by = new Map(pockets.map((p) => [p.i, p]));
const meta = [];
for (let i = 1; i <= 2500; i++) {
  const p = by.get(i);
  if (!p) { meta.push(['', '', '']); continue; }
  const a = Object.fromEntries(p.a || []);
  const stage = p.d ? 'Spirit' : (a[si] || (p.w ? 'Plant' : 'Seed'));
  const rarity = a[ri] || a[sri] || a[ti] || '';
  const body = p.d ? (a[bi] || '') : '';
  meta.push([stage, rarity, body]);
}
writeFileSync(new URL('../lib/world-meta.json', import.meta.url), JSON.stringify({ traitGeneratedAt: raw.generatedAt, pockets: meta }));
console.log('world-meta.json', meta.length, 'pockets');
