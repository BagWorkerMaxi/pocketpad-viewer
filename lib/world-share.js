// Shared helpers for /w/world/<id> link previews and /api/og-world cards.
// Stage is taken from live official API data when present, rarity from the compact snapshot meta.
import { readFileSync } from 'fs';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { SUPPLY } from './pp.js';

const here = dirname(fileURLToPath(import.meta.url));
let meta;

function loadMeta() {
  if (meta) return meta;
  meta = { pockets: [] };
  try { meta = JSON.parse(readFileSync(join(here, 'world-meta.json'), 'utf8')); } catch {}
  return meta;
}

export function snapInfo(id) {
  const row = loadMeta().pockets?.[id - 1];
  if (!row) return { stage: '', rarity: '', name: '' };
  return { stage: row[0] || '', rarity: row[1] || '', name: row[2] || '' };
}

export function stageFromLive(p) {
  if (!p) return '';
  if (p.dead) return 'Spirit';
  if (p.seed && !p.lastWateredAt) return 'Seed';
  if (p.lastWateredAt || (p.stage && p.stage !== 'seed' && p.stage !== 0 && p.stage !== 'Seed')) return 'Plant';
  if (p.seed) return 'Seed';
  return '';
}

export function describeWorld(id, live = {}) {
  const n = Number(id);
  const ok = Number.isInteger(n) && n >= 1 && n <= SUPPLY;
  const snap = ok ? snapInfo(n) : { stage: '', rarity: '', name: '' };
  const stage = stageFromLive(live) || snap.stage || '';
  const name = (live.dead && live.spirit?.name) || snap.name || '';
  const rarity = snap.rarity || live.spirit?.tier || '';
  const who = name ? `${name} (Pocket #${n})` : (ok ? `Pocket #${n}` : 'Pocket World');
  const bits = [stage, rarity].filter(Boolean);
  const title = ok
    ? (bits.length ? `Roam as ${who} · ${bits.join(' · ')} · Pocket World` : `Roam as ${who} · Pocket World`)
    : 'Pocket World · a 3D garden of every Pocket';
  const desc = ok
    ? `Walk a cozy 3D garden of all 2,500 Pockets as ${who}${bits.length ? ` (${bits.join(' · ')})` : ''}. Every Pocket shows how it is doing right now.`
    : 'Roam a cozy 3D garden of all 2,500 Pockets as your own Pocket. No wallet, no sign-in.';
  const alt = ok
    ? `Pocket World card for ${who}${bits.length ? ` — ${bits.join(', ')}` : ''}`
    : 'Pocket World — a 3D garden of all 2,500 Pockets';
  return { ok, id: ok ? n : 0, stage, rarity, name, who, title, desc, alt, bits };
}
