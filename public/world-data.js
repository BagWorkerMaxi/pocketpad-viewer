// Pocket World: pure data helpers (no DOM, no three.js), so they can be tested in Node.
// Layout of the garden, live state per Pocket, and the movement style each Pocket uses.
export const DAY = 864e5, CLOCK = 3 * DAY, SUPPLY = 2500;
export const CELL = 2.2, GAP = 2.0, PAD = 0.8, POND_R = 7.5;

// ---------- deterministic helpers ----------
export function hash32(n) { let h = (n | 0) ^ 0x9e3779b9; h = Math.imul(h ^ (h >>> 16), 2246822507); h = Math.imul(h ^ (h >>> 13), 3266489909); return (h ^ (h >>> 16)) >>> 0; }
export function hashStr(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
export function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// ---------- live state ----------
// Seeds: mounds. Plants: healthy (>48h left), fading (24-48h), wilting (<24h), withered (past the 72h clock, waiting to become a spirit). Spirits: float.
export function stateOf(p, now = Date.now()) {
  if (p.seg === 'reveal') return { k: 'spirit' };
  if (p.seg === 'seed') return { k: 'seed' };
  const left = p.diesAt ? p.diesAt - now : null;
  if (left == null) return { k: 'healthy', left: null };
  return { k: left <= 0 ? 'withered' : left < DAY ? 'wilting' : left < 2 * DAY ? 'fading' : 'healthy', left };
}
export function timeLeft(ms) { if (ms == null) return ''; if (ms <= 0) return 'past its clock'; ms = Math.min(ms, CLOCK); const h = Math.floor(ms / 36e5), m = Math.floor(ms % 36e5 / 6e4); return h >= 1 ? `${h}h ${String(m).padStart(2, '0')}m left` : `${m}m left`; }

// ---------- movement styles ----------
// Ground styles (seeds and plants): one per plant Kind, so the same Pocket always moves the same way.
export const WALK = {
  hop:        { label: 'hop', desc: 'springy little hops', speed: 1.0, k: 2.0 },
  'puff-hop': { label: 'puff-hop', desc: 'long floaty hops, like a dandelion puff', speed: 1.0, k: 1.15 },
  waddle:     { label: 'waddle', desc: 'side-to-side waddle', speed: 0.95, k: 3.2 },
  roll:       { label: 'roll', desc: 'rolls along like a ball', speed: 1.15, k: 1 },
  bounce:     { label: 'bounce', desc: 'big squashy bounces', speed: 1.05, k: 1.6 },
  sway:       { label: 'sway-shuffle', desc: 'slow swaying shuffle', speed: 0.85, k: 3.4 },
  scuttle:    { label: 'scuttle', desc: 'quick tiny scuttling steps', speed: 1.25, k: 7 },
  tumble:     { label: 'tumble', desc: 'tumbles and bounces like tumbleweed', speed: 1.2, k: 1.8 },
  stomp:      { label: 'stomp', desc: 'heavy stomps that shake the ground', speed: 0.8, k: 1.4 },
  slither:    { label: 'slither', desc: 'wiggles side to side like a vine', speed: 1.0, k: 2.2 },
  twirl:      { label: 'twirl', desc: 'spins as it goes', speed: 1.0, k: 2.4 },
  skip:       { label: 'skip', desc: 'happy skipping', speed: 1.1, k: 1.6 },
  paddle:     { label: 'paddle', desc: 'bobs along and can wade into the pond', speed: 0.9, k: 1.8, water: true },
  lunge:      { label: 'snap-lunge', desc: 'pauses, then snaps forward', speed: 1.0, k: 1.1 },
  tiptoe:     { label: 'tiptoe', desc: 'dainty tiptoe steps', speed: 0.95, k: 5 },
};
export const KIND_WALK = {
  'Clover Patch': 'skip', 'Jade Plant': 'waddle', Dandelion: 'puff-hop', 'Sun Daisy': 'twirl', Tumbleweed: 'tumble', Lavender: 'sway',
  'Little Sunflower': 'bounce', 'Strawberry Patch': 'hop', 'Chili Plant': 'scuttle', 'Garden Tulip': 'twirl', 'Meadow Fern': 'sway', 'Snake Plant': 'slither',
  'Thorn Bush': 'scuttle', 'Citrus Tree': 'stomp', 'Prickly Pear': 'waddle', Peony: 'tiptoe', 'Pumpkin Vine': 'roll', Monstera: 'waddle',
  'Moss Ball': 'roll', Hydrangea: 'bounce', 'Rose Bush': 'tiptoe', Ivy: 'slither', 'Apple Tree': 'stomp', Orchid: 'tiptoe', 'Olive Tree': 'stomp',
  Bonsai: 'waddle', 'Weeping Willow': 'sway', Lotus: 'paddle', Baobab: 'stomp', 'Venus Flytrap': 'lunge', Mangrove: 'paddle', Saguaro: 'waddle',
  'Bird of Paradise': 'skip', 'Tree Fern': 'sway', 'Red Maple': 'stomp', 'Cherry Blossom': 'twirl', 'Giant Waterlily': 'paddle', 'Black Rose': 'tiptoe',
  'Corpse Flower': 'stomp', 'Golden Bamboo': 'bounce', Wisteria: 'sway', 'Glow Mushroom': 'bounce', 'Rainbow Eucalyptus': 'stomp', 'Midnight Lotus': 'paddle',
  'Ghost Orchid': 'tiptoe', 'Ghost Pipe': 'slither', 'Coral Bloom': 'paddle', 'Phoenix Palm': 'skip', 'Aurora Fern': 'sway', 'Glass Cactus': 'waddle',
  'Sun Rose': 'twirl', 'Starlight Bonsai': 'waddle', 'Moon Blossom': 'twirl', 'World Tree': 'stomp',
};
// Spirit styles: one per spirit Body. Spirits ignore obstacles and drift over trees, plants and the pond.
export const FLOAT = {
  petal:  { label: 'petal-drift', desc: 'drifts side to side like a falling petal', speed: 0.95, accel: 4, hover: 1.3, trail: '#ffb7d5' },
  ripple: { label: 'ripple-glide', desc: 'smooth, low glide', speed: 1.05, accel: 3.5, hover: 0.9, trail: '#9fe3ff' },
  spore:  { label: 'spore-bob', desc: 'bouncy bobbing that puffs spores', speed: 0.95, accel: 5, hover: 1.2, trail: '#e9d7a8' },
  lazy:   { label: 'lazy-drift', desc: 'slow, sleepy drifting', speed: 0.8, accel: 2, hover: 1.0, trail: '#a8e08a' },
  tether: { label: 'tether-sway', desc: 'swings like a pendulum', speed: 0.95, accel: 4, hover: 1.4, trail: '#c9a27a' },
  heavy:  { label: 'heavy-hover', desc: 'low, heavy hover that takes a moment to get going', speed: 0.85, accel: 2.4, hover: 0.75, trail: '#c8c8c8' },
  wave:   { label: 'wave-surf', desc: 'surfs up and down in waves', speed: 1.1, accel: 4.5, hover: 1.3, trail: '#7fd0ff' },
  buzz:   { label: 'buzz-zip', desc: 'zippy and jittery, like a bee', speed: 1.3, accel: 14, hover: 1.4, trail: '#ffd84a' },
  flicker:{ label: 'flicker-rise', desc: 'flickers like a flame and floats higher', speed: 1.0, accel: 5, hover: 2.0, trail: '#ff8a3d' },
  orbit:  { label: 'orbit-twinkle', desc: 'corkscrews through the air, twinkling', speed: 1.1, accel: 6, hover: 1.6, trail: '#fff3a8' },
};
export const BODY_FLOAT = { Blossom: 'petal', Pond: 'ripple', Fungus: 'spore', Moss: 'lazy', Root: 'tether', Stone: 'heavy', Tide: 'wave', Hive: 'buzz', Ember: 'flicker', Star: 'orbit' };
const TIER_RANK = { Common: 0, Uncommon: 1, Rare: 2, Epic: 3, Legendary: 4, 'One of One': 5 };

export function attrOf(p, names, name) { if (!names || !p?.a) return undefined; const k = names.indexOf(name); if (k < 0) return undefined; const f = p.a.find((x) => x[0] === k); return f ? f[1] : undefined; }
// Returns the full movement profile for a Pocket. Stage modifies the Kind/Body style: seeds are small and quick,
// plants carry a pot (a bit heavier) and slow down when thirsty, spirits float by Body with Tier adding lift and a trail.
export function styleFor(p, names, now = Date.now()) {
  const v = (hash32(p.i) % 1000) / 1000; // tiny per-Pocket variation, still deterministic
  if (p.seg === 'reveal') {
    const body = attrOf(p, names, 'Body') || null, tier = attrOf(p, names, 'Tier') || p.s?.tier || 'Common';
    const keys = Object.keys(FLOAT), key = BODY_FLOAT[body] || keys[hash32(p.i * 7 + 3) % keys.length], f = FLOAT[key];
    const tr = TIER_RANK[tier] ?? 0;
    return { mode: 'float', key, label: f.label, desc: f.desc, by: body ? `${body} body` : 'spirit', tier, speed: f.speed, accel: f.accel, hover: f.hover + tr * 0.15,
      trail: tr >= 2 || (p.rk != null && p.rk <= 250) || key === 'flicker' || key === 'orbit' || key === 'spore' || key === 'petal' ? f.trail : null, glow: tr >= 4 || key === 'flicker' || key === 'orbit', freq: 0.9 + v * 0.2 };
  }
  const kind = p.kind || attrOf(p, names, 'Kind') || null;
  const keys = Object.keys(WALK), key = KIND_WALK[kind] || keys[hashStr(String(kind || p.i)) % keys.length], w = WALK[key];
  const st = stateOf(p, now);
  const seed = p.seg === 'seed';
  const thirst = st.k === 'wilting' ? 0.78 : st.k === 'withered' ? 0.6 : 1;
  return { mode: 'walk', key, label: w.label, desc: w.desc, by: kind || 'its kind', speed: w.speed * (seed ? 1.1 : 1) * thirst, k: w.k * (seed ? 1.25 : 0.92), amp: seed ? 0.8 : 1, water: !!w.water,
    thirsty: thirst < 1, freq: 0.92 + v * 0.16 };
}
// One animation frame for the roaming Pocket. s: style, a: anim state {ph, dist, spin, roll}, m: 0..1 movement, t: seconds, dt.
// Returns lift (y), tilt (radians), scale x/y, lateral offset and an optional event ('thud' / 'land').
export function animate(s, a, m, t, dt, motion = 1) {
  const o = { y: 0, tilt: 0, sx: 1, sy: 1, lat: 0, ev: null };
  const A = (s.amp || 1) * motion;
  if (s.mode === 'float') {
    const f = s.freq, k = s.key;
    let bob = Math.sin(t * 1.2 * f) * 0.14;
    if (k === 'petal') { o.lat = Math.sin(t * 1.1 * f) * 0.32; o.tilt = Math.sin(t * 1.1 * f) * 0.2; }
    else if (k === 'ripple') { bob = Math.sin(t * 0.9 * f) * 0.1; o.tilt = -m * 0.14 * a.face; }
    else if (k === 'spore') { bob = Math.abs(Math.sin(t * 2.4 * f)) * 0.38; const sq = Math.abs(Math.sin(t * 2.4 * f)); o.sy = 0.92 + sq * 0.12; o.sx = 1.06 - sq * 0.08; }
    else if (k === 'lazy') { bob = Math.sin(t * 0.6 * f) * 0.2; o.tilt = Math.sin(t * 0.6 * f) * 0.06; }
    else if (k === 'tether') { o.tilt = Math.sin(t * 1.4 * f) * 0.3; o.lat = Math.sin(t * 1.4 * f) * 0.24; }
    else if (k === 'heavy') { bob = Math.sin(t * 0.7 * f) * 0.05; o.tilt = -m * 0.05 * a.face; }
    else if (k === 'wave') { bob = Math.sin(a.dist * 0.9 + t * 1.1) * 0.42; o.tilt = Math.cos(a.dist * 0.9 + t * 1.1) * 0.2 * a.face; }
    else if (k === 'buzz') { bob = Math.sin(t * 17) * 0.05 + Math.sin(t * 2.1) * 0.12; o.lat = Math.sin(t * 23) * 0.05; o.tilt = Math.sin(t * 19) * 0.05 - m * 0.15 * a.face; }
    else if (k === 'flicker') { o.sy = 1 + Math.sin(t * 13) * 0.05 + Math.sin(t * 7.3) * 0.03; o.sx = 1 - Math.sin(t * 13) * 0.03; bob = Math.sin(t * 1.8 * f) * 0.2; }
    else if (k === 'orbit') { o.lat = Math.cos(t * 2.2 * f) * 0.3; bob = Math.sin(t * 2.2 * f) * 0.3; o.tilt = Math.sin(t * 2.2 * f) * 0.12; }
    o.y = bob * motion; o.lat *= motion; o.tilt *= motion; o.sx = 1 + (o.sx - 1) * motion; o.sy = 1 + (o.sy - 1) * motion;
    return o;
  }
  const ph = a.ph, sn = Math.sin(ph), as = Math.abs(sn), k = s.key;
  switch (k) {
    case 'hop': { o.y = as * 0.45 * m; const sq = 1 - 0.16 * (1 - as) * m; o.sy = sq; o.sx = 1 / sq; break; }
    case 'puff-hop': { o.y = Math.pow(as, 0.6) * 0.8 * m; o.tilt = Math.sin(ph * 0.5) * 0.08 * m; break; }
    case 'waddle': o.tilt = sn * 0.28 * m; o.y = as * 0.06 * m; break;
    case 'roll': o.tilt = -a.roll * a.face; break;
    case 'bounce': { o.y = as * 0.7 * m; const st = 1 + (as - 0.5) * 0.3 * m; o.sy = st; o.sx = 1 / Math.sqrt(st); break; }
    case 'sway': o.tilt = Math.sin(ph * 0.5) * 0.18 * m; o.lat = sn * 0.06 * m; o.y = as * 0.03 * m; break;
    case 'scuttle': o.y = as * 0.05 * m; o.tilt = Math.sin(ph * 2) * 0.06 * m - 0.1 * m * a.face; break;
    case 'tumble': o.tilt = -a.roll * a.face; o.y = as * 0.35 * m; break;
    case 'stomp': o.y = Math.max(0, sn) * 0.24 * m; o.tilt = sn * 0.06 * m; o.sy = 1 - Math.max(0, -sn) * 0.06 * m; break;
    case 'slither': o.lat = sn * 0.22 * m; o.tilt = Math.cos(ph) * 0.15 * m; break;
    case 'twirl': o.sx = Math.cos(a.spin); o.y = as * 0.1 * m; break;
    case 'skip': o.y = Math.abs(Math.sin(ph * 2)) * 0.3 * m; o.tilt = sn * 0.14 * m; break;
    case 'paddle': o.y = sn * 0.06 * m + (a.inWater ? -0.32 : 0); o.tilt = Math.sin(ph * 0.5) * 0.1 * m; break;
    case 'lunge': { const l = Math.max(0, Math.sin(ph)); o.tilt = -l * l * 0.25 * m * a.face; o.sy = 1 - (1 - l) * 0.08 * m; o.sx = 1 + (1 - l) * 0.05 * m; break; }
    case 'tiptoe': o.y = as * 0.08 * m; o.sy = 1 + 0.04 * m; o.tilt = sn * 0.05 * m; break;
  }
  // idle: a slow breathe so the Pocket feels alive
  const idle = 1 - m; o.sy *= 1 + Math.sin(t * 2) * 0.02 * idle;
  if (motion < 1) { o.y *= motion; o.lat *= motion; if (k !== 'roll' && k !== 'tumble') o.tilt *= motion; }
  o.y *= A; return o;
}
// Speed multiplier for styles whose pace changes within a step (snap-lunge surges, paddle is faster in water).
export function paceOf(s, a) {
  if (s.mode !== 'walk') return 1;
  if (s.key === 'lunge') { const l = Math.max(0, Math.sin(a.ph)); return 0.35 + 1.4 * l * l; }
  if (s.key === 'paddle' && a.inWater) return 1.25;
  return 1;
}

// ---------- garden layout ----------
// Plots grouped by owner wallet, biggest wallets near the central pond, single-Pocket wallets on the outskirts.
// Returns { plots:[{owner,x,z,w,d,ids}], pos: Map(id -> {x,z,plot}), bounds, pond:{x,z,r} }.
export function layout(pockets) {
  const by = new Map();
  for (const p of pockets) { const k = (p.o || 'unknown').toLowerCase(); if (!by.has(k)) by.set(k, []); by.get(k).push(p.i); }
  const items = [];
  for (const [owner, ids] of by) {
    ids.sort((a, b) => a - b); const n = ids.length, cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols);
    items.push({ owner, ids, cols, rows, w: cols * CELL + PAD * 2, d: rows * CELL + PAD * 2 });
  }
  items.sort((a, b) => b.ids.length - a.ids.length || (a.owner < b.owner ? -1 : 1));
  const pondItem = { pond: true, w: POND_R * 2 + 3, d: POND_R * 2 + 3 };
  const all = [pondItem, ...items];
  const area = all.reduce((s, it) => s + (it.w + GAP) * (it.d + GAP), 0), target = Math.sqrt(area) * 1.05;
  // shelf packing by depth, then rows and items placed centre-out
  const sorted = [...all].sort((a, b) => (b.pond ? 1 : 0) - (a.pond ? 1 : 0) || b.d - a.d || b.ids.length - a.ids.length);
  const rows = []; let cur = null;
  for (const it of sorted) { const iw = it.w + GAP; if (!cur || cur.w + iw > target) { cur = { items: [], w: 0, d: 0 }; rows.push(cur); } cur.items.push(it); cur.w += iw; cur.d = Math.max(cur.d, it.d + GAP); }
  const rowOrder = []; rows.forEach((r, i) => { if (i === 0) rowOrder.push(r); else if (i % 2) rowOrder.push(r); else rowOrder.unshift(r); });
  // z: stack rows so rows[0] is centred on z=0
  const zc = new Map(); { const i0 = rowOrder.indexOf(rows[0]); let z = -rows[0].d / 2; for (let i = i0 - 1; i >= 0; i--) { z -= rowOrder[i].d; zc.set(rowOrder[i], z + rowOrder[i].d / 2); } z = rows[0].d / 2; zc.set(rows[0], 0); for (let i = i0 + 1; i < rowOrder.length; i++) { zc.set(rowOrder[i], z + rowOrder[i].d / 2); z += rowOrder[i].d; } }
  const plots = [], pos = new Map(); let pond = { x: 0, z: 0, r: POND_R };
  const bounds = { minX: Infinity, maxX: -Infinity, minZ: Infinity, maxZ: -Infinity };
  for (const r of rows) {
    const its = [...r.items].sort((a, b) => (b.pond ? 1 : 0) - (a.pond ? 1 : 0) || b.w * b.d - a.w * a.d);
    const line = []; its.forEach((it, i) => { if (i % 2) line.push(it); else line.unshift(it); }); // biggest in the middle
    let x = -r.w / 2; const z = zc.get(r);
    for (const it of line) {
      const cx = x + (it.w + GAP) / 2; x += it.w + GAP;
      if (it.pond) { pond = { x: cx, z, r: POND_R }; }
      else {
        const plot = { owner: it.owner, x: cx, z, w: it.w, d: it.d, ids: it.ids, n: it.ids.length };
        plots.push(plot);
        it.ids.forEach((id, j) => { const c = j % it.cols, rr = Math.floor(j / it.cols); pos.set(id, { x: cx - it.w / 2 + PAD + CELL * (c + 0.5), z: z - it.d / 2 + PAD + CELL * (rr + 0.5), plot }); });
      }
      bounds.minX = Math.min(bounds.minX, cx - it.w / 2 - GAP); bounds.maxX = Math.max(bounds.maxX, cx + it.w / 2 + GAP);
      bounds.minZ = Math.min(bounds.minZ, z - it.d / 2 - GAP); bounds.maxZ = Math.max(bounds.maxZ, z + it.d / 2 + GAP);
    }
  }
  return { plots, pos, bounds, pond };
}
export function plotAt(L, x, z) { for (const p of L.plots) if (Math.abs(x - p.x) <= p.w / 2 && Math.abs(z - p.z) <= p.d / 2) return p; return null; }

// Move a few Pockets into their new owners' existing plots without re-packing the whole garden
// (a full re-pack would make every plot jump when one sale lands). Returns null if too many moves, so the caller can re-layout.
function reflowPlot(plot, L) {
  const n = plot.ids.length; if (!n) return;
  plot.ids.sort((a, b) => a - b);
  const cols = Math.ceil(Math.sqrt(n)), rows = Math.ceil(n / cols);
  plot.w = cols * CELL + PAD * 2; plot.d = rows * CELL + PAD * 2; plot.n = n;
  plot.ids.forEach((id, j) => { const c = j % cols, r = Math.floor(j / cols); L.pos.set(id, { x: plot.x - plot.w / 2 + PAD + CELL * (c + 0.5), z: plot.z - plot.d / 2 + PAD + CELL * (r + 0.5), plot }); });
}
function addEdgePlot(L, owner) {
  const B = L.bounds, w = CELL + PAD * 2, d = CELL + PAD * 2;
  const x = B.minX + w / 2, z = B.maxZ + GAP + d / 2;
  B.maxZ = z + d / 2 + GAP;
  const plot = { owner, x, z, w, d, ids: [], n: 0 };
  L.plots.push(plot); return plot;
}
export function patchLayout(L, pockets) {
  const now = new Map(); for (const p of pockets) now.set(p.i, (p.o || 'unknown').toLowerCase());
  const moves = [];
  for (const [id, pos] of L.pos) { const o = now.get(id); if (o && pos.plot && o !== pos.plot.owner) moves.push([id, o]); }
  for (const [id, o] of now) if (!L.pos.has(id)) moves.push([id, o]);
  if (!moves.length) return { changed: false, moved: [] };
  if (moves.length > 40) return null;
  const touched = new Set(), moved = [];
  for (const [id, o] of moves) {
    const prev = L.pos.get(id);
    if (prev?.plot) { const ids = prev.plot.ids, ix = ids.indexOf(id); if (ix >= 0) ids.splice(ix, 1); prev.plot.n = ids.length; touched.add(prev.plot); moved.push({ id, x: prev.x, z: prev.z, to: o }); }
    else moved.push({ id, x: null, z: null, to: o });
    let dest = L.plots.find((p) => p.owner === o); if (!dest) dest = addEdgePlot(L, o);
    if (!dest.ids.includes(id)) dest.ids.push(id);
    dest.n = dest.ids.length; touched.add(dest);
  }
  for (const plot of touched) {
    if (!plot.ids.length) { const i = L.plots.indexOf(plot); if (i >= 0) L.plots.splice(i, 1); for (const [id, pos] of L.pos) if (pos.plot === plot) L.pos.delete(id); }
    else reflowPlot(plot, L);
  }
  return { changed: true, moved };
}
