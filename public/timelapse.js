// Garden Timelapse: all 2,500 Pockets growing from mint day to today, each tile changing stage at the
// moment it really did on-chain (public chain logs, see scripts/timelapse.mjs). Every tile shows that Pocket's OWN picture from that
// moment (Pocket Pad's public image store, see scripts/timelapse-art.py). Canvas only, free, no sign-in.
const V = '20261212tl7';
const $ = (s, el = document) => el.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
const N = 2500, COLS = 50, ROWS = 50;
const SPEEDS = [0.5, 1, 2, 4];
const DAY = 86400;
const BASE_RATE = DAY / 1.25; // sim seconds per real second at 1x: about 1.25 s per day
const COL = { seed: '#c79a62', plant: '#8fd46a', spirit: '#ffd27a' };
const NAME = ['Seed', 'Plant', 'Spirit'];

let root = null, ctx = null, opened = 0;
let D = null, tiles = null, sheets = [], ready = [], loading = null, kindA = new Uint8Array(N);
let tMin = 0, tMax = 0, allMax = 0, spiritCap = false, t = 0, playing = false, speed = 1, last = 0, raf = 0, useUTC = false;
let stage = new Int8Array(N).fill(-2), aidx = new Int32Array(N).fill(-9), counts = [0, 0, 0], art = null;
let cv = null, g = null, base = null, bg = null, W = 0, H = 0, cell = 0, cellH = 0, dpr = 1, ro = null;
let fx = [], cam = { s: 1, x: 0.5, y: 0.5 }, camT = { s: 1, x: 0.5, y: 0.5 };
let first = null, mintEnd = 0, moment = null, momentDone = false, mintToast = false;
let focus = null, focusSet = null, hoverJ = -1;
let sub = false, SL = null, viewSamples = null, sampleCache = {}, lastPocket = null, lastWallet = null, lastFocus = null, pending = null;
let graph = null, gctx = null, samples = null, drag = false;
let rec = null;

// ------------------------------------------------------------------------------------------------ data
function loadSheet(n) {
  return new Promise((res) => {
    const i = new Image(); i.onload = () => { sheets[n] = i; ready[n] = true; res(true); }; i.onerror = () => res(false);
    i.src = sheetUrl(n);
  });
}
function sheetUrl(n) { return '/timelapse/tiles-' + n + '.webp?v=' + tiles.v; }
function loadAll() {
  if (loading) return loading;
  loading = Promise.all([
    fetch('/data/timelapse.json').then((r) => { if (!r.ok) throw new Error('timelapse'); return r.json(); }),
    fetch('/timelapse/art.json').then((r) => { if (!r.ok) throw new Error('art'); return r.json(); }),
  ]).then(async ([d, m]) => {
    // growth steps come as [gap, picture*4+kind, ...]: turn each plant period into absolute times + codes
    for (const row of m.art) for (let p = 2; p < row.length; p++) {
      const f = row[p], n = f.length >> 1, T = new Int32Array(n), C = new Int32Array(n); let at = 0;
      for (let k = 0; k < n; k++) { at += f[2 * k]; T[k] = at; C[k] = f[2 * k + 1]; }
      row[p] = { t: T, c: C };
    }
    D = d; tiles = m; sheets = []; ready = [];
    if (!(await loadSheet(0))) throw new Error('atlas');
  });
  loading.catch(() => { loading = null; });
  return loading;
}
// the rest of the pictures load quietly once the garden is up; tiles use the latest picture whose sheet has arrived
let rest = null;
function loadRest() {
  if (rest || !tiles) return; rest = (async () => {
    for (let n = 1; n < tiles.sheets; n++) { if (!root) break; if (ready[n] || await loadSheet(n)) { aidx.fill(-9); if (root && art) { update('jump'); if (focus) renderFocus(); } } }
  })();
}
const isReady = (ai) => ai >= 0 && ready[(ai / tiles.per) | 0] === true;
// the picture to show for token j at time tt: seed, plant (pc = how many times it has been planted so far; the growth step
// reached by tt, with its fade state in kindA[j]) or spirit
function artFor(j, s, pc, tt) {
  const r = tiles.art[j]; kindA[j] = 0;
  if (s === 0) return isReady(r[0]) ? r[0] : -1;
  if (s === 2) return isReady(r[1]) ? r[1] : -1;
  const p = r[1 + Math.max(1, pc)]; if (!p || !p.t.length) return -1;
  let lo = 0, hi = p.t.length - 1, k = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (p.t[m] <= tt) { k = m; lo = m + 1; } else hi = m - 1; }
  while (k >= 0 && !isReady(p.c[k] >> 2)) k--;
  if (k < 0) return -1;
  kindA[j] = p.c[k] & 3; return p.c[k] >> 2;
}
function stageAt(a, tt) {
  if (tt < a[0]) return [-1, -Infinity, 0];
  let s = 0, at = a[0], pc = 0;
  for (let k = 1; k < a.length; k += 2) { if (a[k + 1] > tt) break; if (a[k] === 1) pc++; s = a[k] === 1 ? 1 : a[k] === 2 ? 0 : 2; at = a[k + 1]; }
  return [s, at, pc];
}
function prep() {
  tMax = allMax = D.t1 - D.t0; tMin = -2 * 3600;
  let fs = null, me = 0;
  D.tok.forEach((a, j) => { me = Math.max(me, a[0]); for (let k = 1; k < a.length; k += 2) if (a[k] === 3 && (!fs || a[k + 1] < fs.t)) fs = { j, t: a[k + 1] }; });
  first = fs; mintEnd = me;
  samples = []; viewSamples = { s: samples, n: N };
  const S = 360;
  for (let i = 0; i <= S; i++) { const tt = tMin + (tMax - tMin) * i / S; const c = [0, 0, 0]; for (const a of D.tok) { const s = stageAt(a, tt)[0]; if (s >= 0) c[s]++; } samples.push(c); }
}

// ------------------------------------------------------------------------------------------------ shell
function paintShell() {
  root.innerHTML = `
  <div class="tl-shell">
    <div class="tl-stage">
      <div class="tl-view-col">
        <div class="tl-modes" role="tablist" aria-label="View"><button type="button" role="tab" data-mode="all">All</button><button type="button" role="tab" data-mode="focus">Pocket/Wallet</button></div>
        <div class="tl-wrap" id="tlWrap">
          <canvas class="tl-view" id="tlView" aria-label="All 2,500 Pockets as a garden, changing stage over time"></canvas>
          <div class="tl-hud tl-hud-top">
            <div class="tl-when"><b id="tlDate">Loading the garden…</b><span id="tlDay"></span></div>
            <button type="button" class="tl-tz" id="tlTz" aria-pressed="false" title="Show times in UTC">Local</button>
          </div>
          <div class="tl-hud tl-hud-bot" aria-live="off">
            <span class="tl-ct" data-s="0"><i></i><b id="tlC0">0</b> Seeds</span>
            <span class="tl-ct" data-s="1"><i></i><b id="tlC1">0</b> Plants</span>
            <span class="tl-ct" data-s="2"><i></i><b id="tlC2">0</b> Spirits</span>
          </div>
          <div class="tl-moment" id="tlMoment" hidden></div>
          <div class="tl-toast" id="tlToast" hidden></div>
          <div class="tl-chip" id="tlChip" hidden></div>
          <div class="tl-rec" id="tlRecBadge" hidden><span></span>Recording</div>
          <div class="tl-busy" id="tlBusy"><span></span></div>
        </div>
        <div class="tl-transport">
          <button type="button" class="tl-play" id="tlPlay" aria-label="Play">${ICON.play}</button>
          <div class="tl-scrub" id="tlScrub" role="slider" tabindex="0" aria-label="Time" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0"><canvas id="tlGraph"></canvas></div>
          <div class="tl-speed" role="group" aria-label="Speed">${SPEEDS.map((s) => `<button type="button" data-sp="${s}" aria-pressed="${s === 1}">${s}×</button>`).join('')}</div>
        </div>
      </div>
      <aside class="tl-panel" aria-label="Timelapse controls">
        <form class="tl-ctl" id="tlForm" autocomplete="off">
          <label class="tl-lab" id="tlQLab" for="tlQ">Jump to a Pocket or a wallet</label>
          <div class="tl-row"><input id="tlQ" inputmode="text" placeholder="Pocket # or 0x… wallet" spellcheck="false"><button type="submit" class="tl-btn">Go</button></div>
          <span class="tl-err" id="tlErr" role="alert"></span>
        </form>
        <div class="tl-focus" id="tlFocus" hidden></div>
        <div class="tl-actions">
          <span class="tl-lab">Share it</span>
          <div class="tl-row"><button type="button" class="tl-btn" id="tlClip">Record clip</button><button type="button" class="tl-btn ghost" id="tlImg">Share image</button></div>
          <div class="tl-out" id="tlOut" hidden></div>
        </div>
        <p class="tl-foot">Every change happens at its real time, read from the Pockets contract on-chain, and every tile is that Pocket's own picture from that moment, a new one at each growth step and when it fades or wilts. Times are in your local time unless you switch to UTC.</p>
      </aside>
    </div>
    <p class="tl-foot tl-foot-bot">A free Pocket Viewer tool. Unofficial, not affiliated with Pocket Pad. <a href="#/soil">Back to Pocket Viewer</a></p>
  </div>`;
  cv = $('#tlView', root); g = cv.getContext('2d');
  graph = $('#tlGraph', root); gctx = graph.getContext('2d');
  $('#tlPlay', root).addEventListener('click', () => { if (rec) return; playing ? pause() : play(); });
  $('#tlTz', root).addEventListener('click', (e) => { useUTC = !useUTC; e.currentTarget.textContent = useUTC ? 'UTC' : 'Local'; e.currentTarget.setAttribute('aria-pressed', String(useUTC)); hud(); if (focus) renderFocus(); });
  root.querySelectorAll('[data-sp]').forEach((b) => b.addEventListener('click', () => { speed = Number(b.dataset.sp); root.querySelectorAll('[data-sp]').forEach((x) => x.setAttribute('aria-pressed', String(x === b))); }));
  $('#tlForm', root).addEventListener('submit', (e) => { e.preventDefault(); const q = $('#tlQ', root).value.trim(); if (!q) { setFocus(null, true); return; } setFocus(q, true); });
  $('#tlClip', root).addEventListener('click', recordClip);
  $('#tlImg', root).addEventListener('click', shareImage);
  const sc = $('#tlScrub', root);
  const seek = (e) => { const r = sc.getBoundingClientRect(); setT(tMin + (tMax - tMin) * clamp((e.clientX - r.left) / r.width, 0, 1), true); };
  sc.addEventListener('pointerdown', (e) => { if (rec) return; drag = true; sc.setPointerCapture(e.pointerId); seek(e); });
  sc.addEventListener('pointermove', (e) => { if (drag) seek(e); });
  sc.addEventListener('pointerup', () => { drag = false; });
  sc.addEventListener('pointercancel', () => { drag = false; });
  sc.addEventListener('keydown', (e) => {
    if (rec) return;
    const step = e.shiftKey ? DAY : DAY / 4;
    if (e.key === 'ArrowRight') { e.preventDefault(); setT(t + step, true); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); setT(t - step, true); }
    else if (e.key === 'Home') { e.preventDefault(); setT(tMin, true); }
    else if (e.key === 'End') { e.preventDefault(); setT(tMax, true); }
    else if (e.key === ' ') { e.preventDefault(); playing ? pause() : play(); }
  });
  cv.addEventListener('pointermove', onHover);
  cv.addEventListener('pointerleave', () => { hoverJ = -1; $('#tlChip', root).hidden = true; });
  cv.addEventListener('click', (e) => { const j = tileAt(e); if (j >= 0) { setFocus(String(j + 1), true); } });
  root.querySelectorAll('.tl-modes [data-mode]').forEach((b) => b.addEventListener('click', () => pickMode(b.dataset.mode)));
  ro = new ResizeObserver(() => resize()); ro.observe($('#tlWrap', root)); ro.observe(sc);
}
const ICON = {
  play: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/></svg>',
  pause: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M7 5h3.6v14H7zM13.4 5H17v14h-3.6z" fill="currentColor"/></svg>',
  replay: '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M12 5a7 7 0 1 1-6.6 4.7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/><path d="M4.5 4.5v5h5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
};

// ------------------------------------------------------------------------------------------------ layout + base layer
function resize() {
  if (!cv || !D) return;
  const wrap = $('#tlWrap', root); const css = wrap.clientWidth; if (!css) return;
  dpr = Math.min(2, window.devicePixelRatio || 1);
  dpr = Math.max(dpr, Math.min(3, 2200 / css));   // enough canvas pixels for a big single Pocket on high-density screens
  cell = Math.max(4, Math.floor(css * dpr / COLS)); cellH = Math.round(cell * tiles.h / tiles.w);
  W = cell * COLS; H = cellH * ROWS; cv.width = W; cv.height = H;
  if (sub) { base = null; bg = null; }
  else {
    base = document.createElement('canvas'); base.width = W; base.height = H;
    bg = base.getContext('2d');
    bg.fillStyle = '#120b07'; bg.fillRect(0, 0, W, H);
    for (let j = 0; j < N; j++) drawTile(j, stage[j], aidx[j]);
  }
  layoutSub();
  const r = graph.parentElement.getBoundingClientRect();
  graph.width = Math.round(r.width * dpr); graph.height = Math.round(r.height * dpr);
  drawGraph(); kick();
}
function tileXY(j) { return [(j % COLS) * cell, Math.floor(j / COLS) * cellH]; }
// ------------------------------------------------------------------------------------------------ full-size pictures (Pocket view, small Wallet views)
// The tiles in the sheets are 60x48, so a big single Pocket looked blocky. For the Pocket view (and Wallet views whose tiles are
// drawn bigger than the 60px tile, e.g. small wallets) we load that Pocket's own full-size pictures (2064x672 scenes) on demand through /api/tlhero (same-origin, so clips and
// share images can be exported), and draw them as crisp pixel art. They load silently in the background; until one has loaded, or
// if it is missing or slow, the tile is used. Bigger Wallet grids (e.g. 22 Pockets) keep the crisp, instant 60px tiles.
const HI_TILE_MIN = 60, HI_TIMEOUT = 20000, SRC_CX = 1070, SRC_WIN = 840, SRC_H = 672;
let stems = null, stemsLoad = null;
const hi = new Map();          // tile index -> { img: canvas at native pixel size, pw, ph } | { failed: true } | { pending: true }
let hiQueue = [], hiActive = 0;
function hiWanted() {
  if (!sub || !focus) return false;
  if (focus.type === 'id') return true;
  if (focus.ids.length <= 6) return true;
  return !!SL && SL.cw / dpr > HI_TILE_MIN * 1.25;   // tile shown clearly bigger than its 60px source (CSS px): bigger wallets on phones keep the tiles
}
function loadStems() {
  if (stems || stemsLoad) return stemsLoad;
  stemsLoad = fetch('/timelapse/stems.json?v=' + tiles.v).then((r) => { if (!r.ok) throw new Error('stems'); return r.json(); }).then((j) => { stems = j.stems; }).catch(() => { stemsLoad = null; });
  return stemsLoad;
}
// tile indexes used by one Pocket: seed, spirit and every step of every plant period
function tilesOfToken(j) {
  const row = tiles.art[j], out = new Set();
  if (row[0] >= 0) out.add(row[0]); if (row[1] >= 0) out.add(row[1]);
  for (let p = 2; p < row.length; p++) { const c = row[p].c; for (let k = 0; k < c.length; k++) out.add(c[k] >> 2); }
  return out;
}
let hiGen = 0;
async function prepareHi() {
  if (!hiWanted()) { hiQueue = []; updateHiBadge(); return; }
  const gen = ++hiGen;
  await loadStems();
  if (gen !== hiGen || !stems || !hiWanted()) return;
  const want = new Set(); for (const j of SL ? SL.ids : []) for (const ai of tilesOfToken(j)) want.add(ai);
  // current pictures first, then the rest in order
  const now = SL.ids.map((j) => aidx[j]).filter((a) => a >= 0);
  hiQueue = [...new Set([...now, ...want])].filter((ai) => !hi.has(ai));
  pumpHi(); updateHiBadge();
}
function pumpHi() {
  while (hiActive < 4 && hiQueue.length) {
    const ai = hiQueue.shift(); if (hi.has(ai)) continue;
    const stem = stems && stems[ai]; if (!stem) { hi.set(ai, { failed: true }); continue; }
    hi.set(ai, { pending: true }); hiActive++;
    const img = new Image(); let done = false;
    const finish = (ok) => {   // load, error or timeout: always frees the slot so a slow picture can never stall the queue
      if (done) return; done = true; clearTimeout(timer); hiActive--;
      if (ok) { try { hi.set(ai, makeNative(img)); } catch { hi.set(ai, { failed: true }); } } else hi.set(ai, { failed: true });
      pumpHi(); updateHiBadge(); if (ok) kick();
    };
    const timer = setTimeout(() => { img.src = ''; finish(false); }, HI_TIMEOUT);
    img.onload = () => finish(true);
    img.onerror = () => finish(false);
    img.src = '/api/tlhero?stem=' + encodeURIComponent(stem);
  }
}
// find the pixel-art grid of the scene: the art pixel size (28 scene px for seeds and plants, 14 for spirits, ...) and its offset
function detectGrid(d, w, h) {
  const edges = (axis) => {
    const n = axis === 0 ? w : h, m = axis === 0 ? h : w, cnt = new Int32Array(n);
    for (let b = 0; b < m; b += 2) for (let a = 1; a < n; a++) {
      const i = axis === 0 ? (b * w + a) * 4 : (a * w + b) * 4, k = axis === 0 ? i - 4 : i - w * 4;
      const diff = Math.abs(d[i] - d[k]) + Math.abs(d[i + 1] - d[k + 1]) + Math.abs(d[i + 2] - d[k + 2]);
      if (diff > 90) cnt[a]++;   // only strong edges: soft glows (spirits) would otherwise hide the pixel grid
    }
    return cnt;
  };
  const score = (cnt, p, o) => { let on = 0, all = 0; for (let a = 1; a < cnt.length; a++) { all += cnt[a]; if (((a - o) % p + p) % p === 0) on += cnt[a]; } return all ? on / all : 0; };
  const ex = edges(0), ey = edges(1);
  let best = { p: 1, ox: 0, oy: 0, s: 0 };
  for (const p of [28, 14, 7]) {
    let bx = 0, sx = -1, by = 0, sy = -1;
    for (let o = 0; o < p; o++) { const a = score(ex, p, o), b = score(ey, p, o); if (a > sx) { sx = a; bx = o; } if (b > sy) { sy = b; by = o; } }
    const s = Math.min(sx, sy);
    if (s > 0.9) { best = { p, ox: bx, oy: by, s }; break; }
  }
  return best;
}
function makeNative(img) {
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
  const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0);
  const g = detectGrid(x.getImageData(0, 0, c.width, c.height).data, c.width, c.height), p = g.p;
  // window around the Pocket, snapped outward to the art-pixel grid
  const left = SRC_CX - SRC_WIN / 2, right = SRC_CX + SRC_WIN / 2;
  const x0 = g.ox + Math.floor((left - g.ox) / p) * p, x1 = g.ox + Math.ceil((right - g.ox) / p) * p;
  const y0 = g.oy + Math.floor((0 - g.oy) / p) * p, y1 = Math.min(c.height, g.oy + Math.ceil((SRC_H - g.oy) / p) * p);
  const pw = Math.round((x1 - x0) / p), ph = Math.round((y1 - y0) / p);
  const n = document.createElement('canvas'); n.width = pw; n.height = ph;
  const nx = n.getContext('2d', { willReadFrequently: true });
  const src = x.getImageData(0, 0, c.width, c.height).data, out = nx.createImageData(pw, ph);
  for (let j = 0; j < ph; j++) for (let i = 0; i < pw; i++) {
    const sx = Math.min(c.width - 1, Math.round(x0 + (i + 0.5) * p)), sy = Math.min(c.height - 1, Math.round(y0 + (j + 0.5) * p)), a = (sy * c.width + sx) * 4, b = (j * pw + i) * 4;
    out.data[b] = src[a]; out.data[b + 1] = src[a + 1]; out.data[b + 2] = src[a + 2]; out.data[b + 3] = 255;
  }
  nx.putImageData(out, 0, 0);
  // where the character itself is (used to frame Spirits, whose scene is mostly black), in native pixels
  let bx0 = pw, by0 = ph, bx1 = -1, by1 = -1;
  for (let j = 0; j < ph; j++) for (let i = 0; i < pw; i++) { const b = (j * pw + i) * 4; if (Math.max(out.data[b], out.data[b + 1], out.data[b + 2]) > 60) { if (i < bx0) bx0 = i; if (i > bx1) bx1 = i; if (j < by0) by0 = j; if (j > by1) by1 = j; } }
  return { img: n, pw, ph, p, box: bx1 >= bx0 ? [bx0, by0, bx1 + 1, by1 + 1] : null };
}
function hiFor(ai) { if (!hiWanted() || ai < 0) return null; const e = hi.get(ai); return e && e.img ? e : null; }
function updateHiBadge() { /* full-size pictures load silently: no overlay on the garden */ }

const PLOT = ['#2a1b11', '#16291a', '#2d2214'];
const RIM = ['rgba(0,0,0,0)', 'rgba(143,212,106,.38)', 'rgba(255,210,122,.6)'];
function drawTile(j, s, ai, c = bg, scale = 1, alpha = 1, rect = null) {
  const rr = rect || rectOf(j); if (!rr) return;
  const [x, y] = rr, cell = rr[2], cellH = rr[3], gap = rect ? (cell >= 40 ? 2 : cell >= 14 ? 1 : 0) : (cell >= 10 ? 1 : 0);
  if (s < 0 || ai < 0) {
    c.fillStyle = '#160e09'; c.fillRect(x + gap, y + gap, cell - gap * 2, cellH - gap * 2);
    if (s >= 0) { c.fillStyle = PLOT[s]; c.fillRect(x + gap, y + gap, cell - gap * 2, cellH - gap * 2); }
    else if (cell >= 8) { c.fillStyle = 'rgba(255,236,210,.05)'; c.fillRect(x + cell / 2 - 1, y + cellH / 2 - 1, 2, 2); }
    return;
  }
  const T = tiles, li = ai % T.per, sx = (li % T.cols) * T.w, sy = Math.floor(li / T.cols) * T.h;
  const w = (cell - gap * 2) * scale, h = (cellH - gap * 2) * scale, dx = x + cell / 2 - w / 2, dy = y + cellH - gap - h;
  const hiE = hiFor(ai);
  if (hiE && s === 2 && sub && SL && SL.ids.length === 1 && hiE.box) {
    // a Spirit in Pocket view: zoom to the Spirit itself (plus a little of its glow) so it fills the frame instead of floating in black
    const [bx0, by0, bx1, by1] = hiE.box, bw = bx1 - bx0, bh = by1 - by0, m = Math.max(bw, bh) * 0.1;
    const sw = bw + m * 2, sh = bh + m * 2;
    let k = Math.min(w / sw, h / sh); const ki = Math.floor(k); if (ki >= 1 && ki >= k * 0.86) k = ki;   // whole-number enlargement when it barely costs size
    c.imageSmoothingEnabled = k < 1; c.imageSmoothingQuality = 'high'; c.globalAlpha = alpha;
    c.save(); c.beginPath(); c.rect(x, y, cell, cellH); c.clip();
    c.drawImage(hiE.img, bx0 - m, by0 - m, sw, sh, x + cell / 2 - sw * k / 2, y + cellH / 2 - sh * k / 2, sw * k, sh * k);
    c.restore(); c.globalAlpha = 1; return;
  }
  if (hiE) {
    // crisp pixel art: whole-number enlargement of the native pixels when it fits, otherwise the largest clean fit
    let k = Math.floor(Math.min(w / hiE.pw, h / hiE.ph)); if (k < 1) k = Math.min(w / hiE.pw, h / hiE.ph);
    const dw = hiE.pw * k, dh = hiE.ph * k;
    c.imageSmoothingEnabled = k < 1; c.imageSmoothingQuality = 'high'; c.globalAlpha = alpha;
    c.drawImage(hiE.img, dx + (w - dw) / 2, dy + (h - dh) / 2, dw, dh);
    c.globalAlpha = 1; return;
  }
  c.imageSmoothingEnabled = !(sub && cell > tiles.w * 1.5); c.imageSmoothingQuality = 'high'; c.globalAlpha = alpha;   // big single pictures: crisp pixel-art blocks instead of blur
  c.drawImage(sheets[(ai / T.per) | 0], sx, sy, T.w, T.h, dx, dy, w, h);
  c.globalAlpha = 1;
  if (s > 0 && scale === 1 && !rect) { c.strokeStyle = RIM[s]; c.lineWidth = 1; c.strokeRect(x + gap + 0.5, y + gap + 0.5, cell - gap * 2 - 1, cellH - gap * 2 - 1); }
}
// where tile j is drawn, in canvas pixels: the full garden, or its place in the Pocket / Wallet view
function rectOf(j) {
  if (!sub) return [tileXY(j)[0], tileXY(j)[1], cell, cellH];
  if (!SL) return null;
  const k = SL.pos.get(j); if (k == null) return null;
  const c = k % SL.cols, r = Math.floor(k / SL.cols);
  return [SL.ox + (c + (k >= SL.ids.length - SL.nlast ? SL.extra / 2 : 0)) * (SL.cw + SL.gap), SL.oy + r * (SL.ch + SL.gap), SL.cw, SL.ch];
}
// layout of the Pocket / Wallet view: a grid of the shown Pockets that fills the canvas, tiles keep their 5:4 shape
function layoutSub() {
  if (!sub || !focus || !W) { SL = null; return; }
  const ids = (focus.type === 'id' ? [focus.id] : focus.ids).map((i) => i - 1), n = ids.length, cssW = $('#tlWrap', root)?.clientWidth || 1000;
  const narrow = cssW < 620, one0 = n === 1, padX = W * (one0 ? 0.035 : narrow ? 0.03 : 0.035), top = H * (one0 ? 0.035 : narrow ? 0.2 : 0.15), bot = H * (one0 ? 0.035 : narrow ? 0.19 : 0.14), aw = W - padX * 2, ah = H - top - bot;   // one Pocket: the picture fills the frame, the date sits over its top corner
  let best = null;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols), gap = n === 1 ? 0 : Math.min(aw / cols, ah / rows) * 0.06;
    let cw = (aw - gap * (cols - 1)) / cols, ch = cw * 0.8;
    if (ch * rows + gap * (rows - 1) > ah) { ch = (ah - gap * (rows - 1)) / rows; cw = ch * 1.25; }
    if (!best || cw > best.cw) best = { cols, rows, cw, ch, gap };
  }
  const { cols, rows, cw, ch, gap } = best, nlast = n - (rows - 1) * cols;
  SL = { ids, cols, rows, cw, ch, gap, nlast: rows > 1 ? nlast : 0, extra: rows > 1 ? cols - nlast : 0, ox: (W - (cols * cw + (cols - 1) * gap)) / 2, oy: top + (ah - (rows * ch + (rows - 1) * gap)) / 2, pos: new Map(ids.map((j, k) => [j, k])) };
}


// ------------------------------------------------------------------------------------------------ time
function setT(nt, user) {
  const prev = t; t = clamp(nt, tMin, tMax);
  if (user && first && t < first.t) momentDone = false;
  if (user && t < mintEnd) mintToast = false;
  update(Math.abs(t - prev) < DAY * 0.6 && !user ? 'anim' : user && Math.abs(t - prev) < DAY / 3 ? 'anim' : 'jump');
  kick();
}
function update(mode) {
  const now = performance.now();
  for (let j = 0; j < N; j++) {
    const [s, , pc] = stageAt(D.tok[j], t);
    const ai = s < 0 ? -1 : artFor(j, s, pc, t);
    if (s === stage[j] && ai === aidx[j]) continue;
    const old = stage[j], oldAi = aidx[j]; stage[j] = s; aidx[j] = ai;
    if (s === old && s === 1 && mode === 'anim' && oldAi >= 0 && ai >= 0 && cell >= 6) { // the plant's picture changed: it grew, or faded / recovered
      fx.push({ j, kind: kindA[j] === 0 ? 'grow' : 'fade', from: s, fromAi: oldAi, toAi: ai, start: now }); if (fx.length > 420) fx.splice(0, fx.length - 420);
    }
    if (s !== old) { if (old >= 0) counts[old]--; if (s >= 0) counts[s]++; }
    if (bg && !sub) drawTile(j, s, ai);
    if (mode === 'anim' && old > -2 && s !== old) {
      const kind = s === -1 ? null : old === -1 ? 'mint' : s === 1 ? 'plant' : s === 2 ? 'spirit' : 'reset';
      if (kind) { fx.push({ j, kind, from: old, fromAi: oldAi, toAi: ai, start: now }); if (fx.length > 420) fx.splice(0, fx.length - 420); }
    }
  }
  hud();
}
function play() {
  if (!D) return;
  if (t >= tMax - 1) { setT(tMin, true); momentDone = false; mintToast = false; }
  playing = true; last = performance.now(); $('#tlPlay', root).innerHTML = ICON.pause; $('#tlPlay', root).setAttribute('aria-label', 'Pause'); kick();
}
function pause() {
  playing = false; if (!root) return; const b = $('#tlPlay', root); b.innerHTML = t >= tMax - 1 ? ICON.replay : ICON.play; b.setAttribute('aria-label', t >= tMax - 1 ? 'Replay' : 'Play');
}
function rate() {
  let r = BASE_RATE * (rec ? rec.speed : speed);
  if (t < mintEnd + 1800 && t > tMin) r *= 0.22; // mint day is dense: ease through it so the planting wave reads
  if (moment && performance.now() < moment.until) r *= 0.04;
  return r;
}
function kick() { if (!raf && root) { last = performance.now(); raf = requestAnimationFrame(frame); } }
function frame(now) {
  raf = 0; if (!root) return;
  const dt = Math.min(0.1, (now - last) / 1000); last = now;
  if (playing && !drag) {
    const nt = t + rate() * dt;
    if (!sub && first && !momentDone && t < first.t && nt >= first.t) { momentDone = true; startMoment(now); }
    if (!sub && !mintToast && t < mintEnd && nt >= mintEnd) { mintToast = true; toast('Mint complete · all 2,500 Pockets planted as Seeds'); }
    t = Math.min(tMax, nt); update('anim');
    if (t >= tMax) { if (rec) rec.endAt ??= now + (spiritCap ? 2400 : 1600); else pause(); }
  }
  // camera
  if (moment && now > moment.until && !moment.out) { moment.out = true; $('#tlMoment', root).classList.remove('on'); setTimeout(() => { if (root) $('#tlMoment', root).hidden = true; }, 500); }
  if (moment && now > moment.until + 900) moment = null;
  camT = { s: 1, x: 0.5, y: 0.5 };
  const k = 1 - Math.pow(0.0025, dt);
  cam.s += (camT.s - cam.s) * k; cam.x += (camT.x - cam.x) * k; cam.y += (camT.y - cam.y) * k;
  draw(now);
  drawGraph();
  if (rec) recFrame(now);
  fx = fx.filter((f) => now - f.start < 1400);
  const moving = Math.abs(camT.s - cam.s) > 0.002 || Math.abs(camT.x - cam.x) > 0.0005 || Math.abs(camT.y - cam.y) > 0.0005;
  if (playing || fx.length || moving || moment || drag || focusSet || rec) raf = requestAnimationFrame(frame);
}
function centerOf(j, s) {
  const [x, y] = tileXY(j); const half = 0.5 / s;
  return { x: clamp((x + cell / 2) / W, half, 1 - half), y: clamp((y + cellH / 2) / H, half, 1 - half) };
}
function focusCam() {
  if (focusSet && focusSet.size === 1) { const j = focusSet.values().next().value; return { s: 2.2, ...centerOf(j, 2.2) }; }
  return { s: 1, x: 0.5, y: 0.5 };
}

// ------------------------------------------------------------------------------------------------ drawing
const markCache = {};
function pocketMarks(id) {
  if (markCache[id]) return markCache[id];
  const out = [], a = D.tok[id - 1], row = tiles.art[id - 1]; let pc = 0;
  for (let k = 1; k < a.length; k += 2) if (a[k] === 1) { pc++; const p = row[1 + pc]; if (p) for (let q = 1; q < p.t.length; q++) out.push({ t: p.t[q], c: (p.c[q] & 3) ? 'rgba(222,184,96,.9)' : 'rgba(143,212,106,.85)' }); if (!p || !p.t.length || p.t[0] !== a[k + 1]) out.push({ t: a[k + 1], c: 'rgba(255,244,223,.8)' }); }
  else out.push({ t: a[k + 1], c: a[k] === 3 ? 'rgba(255,210,122,.95)' : 'rgba(214,150,120,.9)' });
  return (markCache[id] = out);
}
function drawSub(now) {
  if (!SL) layoutSub();
  g.setTransform(1, 0, 0, 1, 0, 0);
  const bgd = g.createRadialGradient(W / 2, H * 0.48, 0, W / 2, H * 0.48, W * 0.62); bgd.addColorStop(0, '#2a1c11'); bgd.addColorStop(1, '#0e0805');
  g.fillStyle = bgd; g.fillRect(0, 0, W, H);
  if (!SL) return;
  const one = SL.ids.length === 1;
  for (const j of SL.ids) {
    const rc = rectOf(j); if (!rc) continue;
    const st = stage[j] < 0 ? -1 : stage[j];
    g.save(); g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = rc[2] * 0.06; g.shadowOffsetY = rc[2] * 0.02;
    g.fillStyle = '#160e09'; g.beginPath(); g.roundRect(rc[0], rc[1], rc[2], rc[3], Math.min(18, rc[2] * 0.035)); g.fill(); g.restore();
    g.save(); g.beginPath(); g.roundRect(rc[0], rc[1], rc[2], rc[3], Math.min(18, rc[2] * 0.035)); g.clip();
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
    drawTile(j, st, aidx[j], g, 1, 1, rc);
    g.restore();
    if (st > 0) { g.strokeStyle = st === 2 ? 'rgba(255,210,122,.55)' : 'rgba(143,212,106,.4)'; g.lineWidth = Math.max(1, rc[2] * 0.004); g.beginPath(); g.roundRect(rc[0] + 0.5, rc[1] + 0.5, rc[2] - 1, rc[3] - 1, Math.min(18, rc[2] * 0.035)); g.stroke(); }
    if (!one && rc[2] > 46) { g.fillStyle = 'rgba(255,244,223,.72)'; g.font = '600 ' + Math.max(9, Math.round(rc[2] * 0.075)) + 'px "Inter", system-ui, sans-serif'; g.textAlign = 'left'; g.textBaseline = 'top'; g.fillText('#' + (j + 1), rc[0] + rc[2] * 0.04, rc[1] + rc[2] * 0.035); }
  }
  for (const f of fx) if (SL.pos.has(f.j)) drawFx(f, now);
  const v = g.createRadialGradient(W / 2, H / 2, H * 0.4, W / 2, H / 2, W * 0.75); v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(8,4,2,.5)'); g.fillStyle = v; g.fillRect(0, 0, W, H);
}
function draw(now) {
  if (sub) { drawSub(now); return; }
  if (!base) return;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.fillStyle = '#100906'; g.fillRect(0, 0, W, H);
  g.setTransform(cam.s, 0, 0, cam.s, W / 2 - cam.x * W * cam.s, H / 2 - cam.y * H * cam.s);
  g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
  g.drawImage(base, 0, 0);
  for (const f of fx) drawFx(f, now);
  if (moment && first) {
    const [x, y] = tileXY(first.j), p = (now - moment.start) / 1000;
    g.save(); g.globalCompositeOperation = 'lighter';
    const r = cell * (1.2 + 0.25 * Math.sin(p * 4));
    const gr = g.createRadialGradient(x + cell / 2, y + cellH / 2, 0, x + cell / 2, y + cellH / 2, r * 2.2); gr.addColorStop(0, 'rgba(255,220,140,.55)'); gr.addColorStop(1, 'rgba(255,220,140,0)');
    g.fillStyle = gr; g.fillRect(x - r * 2, y - r * 2, cell + r * 4, cellH + r * 4); g.restore();
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
  // vignette
  const v = g.createRadialGradient(W / 2, H / 2, H * 0.35, W / 2, H / 2, W * 0.72);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(8,4,2,.55)'); g.fillStyle = v; g.fillRect(0, 0, W, H);
}
function drawFx(f, now) {
  const p = (now - f.start) / 1000; const rc = rectOf(f.j); if (!rc) return; const [x, y] = rc; const cw = rc[2], ch = rc[3], cx = x + cw / 2, cy = y + ch / 2, cell = cw, cellH = ch;
  if (f.kind === 'mint') {
    if (p > 0.7) return; const a = 1 - ease(p / 0.7);
    g.fillStyle = 'rgba(22,14,9,' + a.toFixed(3) + ')'; g.fillRect(x, y, cell, cellH);
    g.fillStyle = 'rgba(255,236,190,' + (a * 0.5).toFixed(3) + ')'; g.fillRect(cx - cell * 0.08, y + cellH * (0.15 + 0.5 * ease(p / 0.7)), cell * 0.16, cell * 0.16);
    return;
  }
  if (f.kind === 'grow') {   // a growth step: the new picture swells a touch and settles, with a soft green lift
    if (p > 0.7) return; const q = p / 0.7, a = 1 - q, pop = 1 + 0.2 * Math.sin(Math.min(1, q * 1.7) * Math.PI) * a;
    g.save(); g.globalCompositeOperation = 'lighter';
    const gr = g.createRadialGradient(cx, cy + cellH * 0.1, 0, cx, cy + cellH * 0.1, cell * 1.05); gr.addColorStop(0, 'rgba(160,240,120,' + (a * 0.32).toFixed(3) + ')'); gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr; g.fillRect(cx - cell * 1.1, cy - cell, cell * 2.2, cell * 2.2); g.restore();
    if (pop > 1.01) { g.save(); drawTile(f.j, 1, f.toAi, g, pop, 1); g.restore(); }
    return;
  }
  if (f.kind === 'fade') {   // thirsty / wilting (or back to healthy): cross-fade from the previous picture
    if (p > 0.6) return; const a = 1 - ease(p / 0.6);
    g.save(); drawTile(f.j, 1, f.fromAi, g, 1, a); g.restore();
    return;
  }
  if (f.kind === 'reset') {
    if (p > 1.1) return; const a = 1 - p / 1.1;
    g.save(); drawTile(f.j, 1, f.fromAi, g, 1 - 0.45 * ease(p / 0.8), a * 0.85); g.restore();
    g.fillStyle = 'rgba(40,24,16,' + (a * 0.35).toFixed(3) + ')'; g.fillRect(x, y, cell, cellH);
    g.strokeStyle = 'rgba(214,150,120,' + (a * 0.6).toFixed(3) + ')'; g.lineWidth = Math.max(1, cell * 0.06); g.strokeRect(x + 1, y + 1, cell - 2, cellH - 2);
    return;
  }
  const spirit = f.kind === 'spirit', dur = spirit ? 1.4 : 1.0; if (p > dur) return;
  const q = p / dur, a = 1 - q;
  g.save(); g.globalCompositeOperation = 'lighter';
  const R = cell * (spirit ? 0.6 + 2.4 * ease(q) : 0.5 + 1.4 * ease(q));
  g.strokeStyle = (spirit ? 'rgba(255,214,130,' : 'rgba(160,240,120,') + (a * 0.85).toFixed(3) + ')';
  g.lineWidth = Math.max(1, cell * (spirit ? 0.12 : 0.09) * a + 0.5);
  g.beginPath(); g.arc(cx, cy, R, 0, Math.PI * 2); g.stroke();
  const gr = g.createRadialGradient(cx, cy, 0, cx, cy, cell * (spirit ? 1.8 : 1.1));
  gr.addColorStop(0, (spirit ? 'rgba(255,224,150,' : 'rgba(170,250,130,') + (a * 0.6).toFixed(3) + ')'); gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = gr; g.fillRect(cx - cell * 2, cy - cell * 2, cell * 4, cell * 4);
  if (spirit) { const h = cell * 3.2 * ease(q); const lg = g.createLinearGradient(0, cy - h, 0, cy); lg.addColorStop(0, 'rgba(255,230,170,0)'); lg.addColorStop(1, 'rgba(255,230,170,' + (a * 0.5).toFixed(3) + ')'); g.fillStyle = lg; g.fillRect(cx - cell * 0.25, cy - h, cell * 0.5, h); }
  g.restore();
  const pop = q < 0.35 ? 1 + 0.35 * Math.sin((q / 0.35) * Math.PI) : 1;
  if (pop > 1.01) { g.save(); drawTile(f.j, spirit ? 2 : 1, f.toAi, g, pop, 1); g.restore(); }
}
function drawFocus(now) {
  g.save();
  g.fillStyle = 'rgba(10,6,3,.66)';
  g.beginPath(); g.rect(-W, -H, W * 3, H * 3);
  for (const j of focusSet) { const [x, y] = tileXY(j); g.rect(x + cell, y, -cell, cellH); }
  g.fill('evenodd');
  const pulse = 0.55 + 0.45 * Math.sin(now / 320);
  g.strokeStyle = 'rgba(255,214,140,' + pulse.toFixed(3) + ')'; g.lineWidth = Math.max(1.5, cell * 0.09) / Math.max(1, cam.s * 0.7);
  for (const j of focusSet) { const [x, y] = tileXY(j); g.strokeRect(x + 0.5, y + 0.5, cell - 1, cellH - 1); }
  g.restore();
}
function drawGraph() {
  if (!gctx || !samples) return;
  const vs = viewSamples || { s: samples, n: N }, samples2 = vs.s, NN = vs.n;
  const w = graph.width, h = graph.height, S = samples2.length - 1;
  gctx.clearRect(0, 0, w, h);
  const px = (t - tMin) / (tMax - tMin) * w;
  const top = h * 0.12, hh = h * 0.76;
  for (let pass = 0; pass < 2; pass++) {
    gctx.save(); gctx.beginPath(); pass === 0 ? gctx.rect(0, 0, px, h) : gctx.rect(px, 0, w - px, h); gctx.clip();
    gctx.globalAlpha = pass === 0 ? 0.95 : 0.28;
    const layers = [[2, COL.spirit], [1, COL.plant], [0, COL.seed]];
    let acc = new Array(S + 1).fill(0);
    for (const [s, color] of layers) {
      gctx.beginPath();
      for (let i = 0; i <= S; i++) { const x = i / S * w, y = top + hh - (acc[i] + samples2[i][s]) / NN * hh; i ? gctx.lineTo(x, y) : gctx.moveTo(x, y); }
      for (let i = S; i >= 0; i--) gctx.lineTo(i / S * w, top + hh - acc[i] / NN * hh);
      gctx.closePath(); gctx.fillStyle = color; gctx.fill();
      for (let i = 0; i <= S; i++) acc[i] += samples2[i][s];
    }
    gctx.restore();
  }
  if (sub && focus.type === 'id') {   // the Pocket's own moments: growth steps (green), fades (amber), stage changes (cream)
    for (const m of pocketMarks(focus.id)) { const x = (m.t - tMin) / (tMax - tMin) * w; if (x < 0 || x > w) continue; gctx.fillStyle = m.c; gctx.fillRect(x - dpr, top * 0.35, 2 * dpr, h - top * 0.7); }
  } else if (first && !sub) { const fxp = (first.t - tMin) / (tMax - tMin) * w; gctx.fillStyle = '#fff3d6'; gctx.beginPath(); gctx.arc(fxp, top * 0.6 + 1, 2.4 * dpr, 0, Math.PI * 2); gctx.fill(); }
  gctx.fillStyle = '#fff8ea'; gctx.fillRect(Math.round(px) - dpr, 0, 2 * dpr, h);
  gctx.beginPath(); gctx.arc(px, h / 2, 6 * dpr, 0, Math.PI * 2); gctx.fill();
  gctx.strokeStyle = 'rgba(18,11,7,.9)'; gctx.lineWidth = 2 * dpr; gctx.stroke();
  const sc = $('#tlScrub', root); if (sc) { sc.setAttribute('aria-valuenow', String(Math.round((t - tMin) / (tMax - tMin) * 100))); sc.setAttribute('aria-valuetext', fmt(t)); }
}

// ------------------------------------------------------------------------------------------------ HUD
function fmtD(tt) { return fmt(tt, { hour: undefined, minute: undefined, year: undefined }).replace(/ UTC$/, ''); }
function fmt(tt, opts) {
  const d = new Date((D.t0 + tt) * 1000);
  return new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit', ...(useUTC ? { timeZone: 'UTC' } : {}), ...opts }).format(d) + (useUTC ? ' UTC' : '');
}
function dayN(tt) { return Math.floor((tt - 0) / DAY) + 1; }
function hud() {
  if (!root || !D) return;
  $('#tlDate', root).textContent = t < 0 ? 'Before mint' : fmt(t);
  $('#tlDay', root).textContent = t < 0 ? 'The garden is empty' : t >= tMax - 1 ? 'Day ' + dayN(t) + ' · today' : 'Day ' + dayN(t);
  const c = [0, 0, 0];
  if (sub && focus) { for (const id of viewIds()) { const s = stageAt(D.tok[id - 1], t)[0]; if (s >= 0) c[s]++; } } else { for (let s = 0; s < 3; s++) c[s] = counts[s]; }
  for (let s = 0; s < 3; s++) $('#tlC' + s, root).textContent = c[s].toLocaleString();
  if (sub && focus && focus.type === 'id') { const id = focus.id, m0 = D.tok[id - 1][0]; $('#tlDay', root).textContent = t < m0 ? 'Before mint' : 'Pocket #' + id + ' · Day ' + (Math.floor((t - m0) / DAY) + 1) + (t >= tMax - 1 ? (spiritCap ? ' · became a Spirit' : ' · today') : ''); }
  else if (sub && focus) { const m0 = tMin; $('#tlDay', root).textContent = focus.ids.length + ' Pocket' + (focus.ids.length === 1 ? '' : 's') + ' · Day ' + (Math.floor((t - m0) / DAY) + 1) + (t >= tMax - 1 ? ' · today' : ''); }
}
function toast(msg) {
  const el = $('#tlToast', root); if (!el) return; el.textContent = msg; el.hidden = false; requestAnimationFrame(() => el.classList.add('on'));
  clearTimeout(toast.h); toast.h = setTimeout(() => { el.classList.remove('on'); setTimeout(() => { el.hidden = true; }, 400); }, 2600);
}
function startMoment(now) {
  moment = { start: now, until: now + 3200 };
  const el = $('#tlMoment', root);
  el.innerHTML = `<span>The first Spirit rises</span><b>Pocket #${first.j + 1}</b><small>${fmt(first.t)}</small>`;
  el.hidden = false; requestAnimationFrame(() => el.classList.add('on'));
}
function tileAt(e) {
  if (!W || !H) return -1;
  if (sub) { const r0 = cv.getBoundingClientRect(), x = (e.clientX - r0.left) / r0.width * W, y = (e.clientY - r0.top) / r0.height * H;
    if (!SL) return -1;
    for (let k = 0; k < SL.ids.length; k++) { const c = k % SL.cols, r = Math.floor(k / SL.cols), px = SL.ox + (c + (k === SL.ids.length - SL.nlast ? SL.extra / 2 : 0)) * (SL.cw + SL.gap), py = SL.oy + r * (SL.ch + SL.gap);
      if (x >= px && x < px + SL.cw && y >= py && y < py + SL.ch) return SL.ids[k]; }
    return -1; }
  const r = cv.getBoundingClientRect(); const px = (e.clientX - r.left) / r.width * W, py = (e.clientY - r.top) / r.height * H;
  const wx = (px - (W / 2 - cam.x * W * cam.s)) / cam.s, wy = (py - (H / 2 - cam.y * H * cam.s)) / cam.s;
  const c = Math.floor(wx / cell), rr = Math.floor(wy / cellH);
  if (c < 0 || rr < 0 || c >= COLS || rr >= COLS) return -1;
  const j = rr * COLS + c; return j < N ? j : -1;
}
function onHover(e) {
  if (e.pointerType === 'touch') return;
  const j = tileAt(e), chip = $('#tlChip', root);
  if (j < 0) { chip.hidden = true; return; }
  hoverJ = j; const [s, at] = stageAt(D.tok[j], t);
  chip.textContent = '#' + (j + 1) + ' · ' + (s < 0 ? 'Not minted yet' : NAME[s] + (at > -Infinity ? ' since ' + fmt(at, { hour: undefined, minute: undefined, year: undefined }).replace(/ UTC$/, '') : ''));
  const r = cv.parentElement.getBoundingClientRect();
  chip.style.left = clamp(e.clientX - r.left + 14, 8, r.width - 190) + 'px'; chip.style.top = clamp(e.clientY - r.top + 14, 8, r.height - 40) + 'px'; chip.hidden = false;
}

// ------------------------------------------------------------------------------------------------ focus
function setFocus(q, push, viaTab) {
  const err = $('#tlErr', root); err.textContent = '';
  const wasSub = sub, oldStart = tMin;
  if (!q) { focus = null; focusSet = null; $('#tlFocus', root).hidden = true; $('#tlQ', root).value = ''; if (push) history.replaceState(null, '', '#/timelapse'); }
  else if (/^#?\d{1,4}$/.test(q)) {
    const id = Number(q.replace('#', '')); if (id < 1 || id > N) { err.textContent = 'Pocket numbers go from 1 to 2,500.'; return; }
    focus = { type: 'id', id }; focusSet = new Set([id - 1]); lastPocket = id; lastFocus = { type: 'id', q: String(id) };
    if (push) history.replaceState(null, '', '#/timelapse/' + id);
  } else if (/^0x[0-9a-f]{40}$/i.test(q)) {
    const addr = q.toLowerCase(); const ids = [];
    for (const p of ctx.byId().values()) if ((p.o || '').toLowerCase() === addr) ids.push(p.i);
    if (!ids.length) { err.textContent = 'That wallet holds no Pockets right now.'; return; }
    ids.sort((a, b) => a - b); focus = { type: 'wallet', addr, ids }; focusSet = new Set(ids.map((i) => i - 1)); lastWallet = addr; lastFocus = { type: 'wallet', q: addr };
    if (push) history.replaceState(null, '', '#/timelapse/' + addr);
  } else { err.textContent = 'Type a Pocket number, or a wallet that starts with 0x.'; return; }
  if (focus) $('#tlQ', root).value = focus.type === 'id' ? '#' + focus.id : focus.addr;
  sub = !!focus;
  pending = null;
  applyRange(wasSub, oldStart);
  syncModes();
  renderFocus(); kick();
}
function pickMode(m) {
  const err = $('#tlErr', root);
  if (m === 'all') { setFocus(null, true); return; }
  if (m === 'focus') {
    if (focus) { syncModes(); return; }
    if (lastFocus) { setFocus(lastFocus.q, true); if (focus) return; }
  }
  pending = 'focus'; err.textContent = '';
  const lab = $('#tlQLab', root), inp = $('#tlQ', root);
  lab.textContent = 'Jump to a Pocket or a wallet';
  inp.placeholder = 'Pocket # or 0x… wallet';
  root.querySelectorAll('.tl-modes [data-mode]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === 'focus')));
  inp.focus();
}
function syncModes() {
  const m = pending || focus ? 'focus' : 'all';
  root.querySelectorAll('.tl-modes [data-mode]').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.mode === m)));
  const lab = $('#tlQLab', root); if (lab) lab.textContent = 'Jump to a Pocket or a wallet';
}
// Pocket / Wallet views: the scrubber starts at the mint of the shown Pocket(s); switching views keeps the moment on screen when it is in range
function applyRange(wasSub, oldStart) {
  const allMin = -2 * 3600;
  if (!sub) tMin = allMin;
  else if (focus.type === 'id') tMin = D.tok[focus.id - 1][0];
  else tMin = Math.min(...focus.ids.map((id) => D.tok[id - 1][0]));
  // one Pocket that is a Spirit now: its story ends at the moment it became a Spirit, not today
  tMax = allMax; spiritCap = false;
  if (sub && focus.type === 'id') { const a = D.tok[focus.id - 1]; if (a.length > 1 && a[a.length - 2] === 3) { tMax = Math.max(a[a.length - 1], tMin + 60); spiritCap = true; } }
  if (t > tMax) t = tMax;
  layoutSub();
  prepareHi();
  buildSamples();
  if (t < tMin) t = tMin;
  if (wasSub !== sub) { if (sub) { pause(); setT(tMin, true); play(); } else if (t < allMin) t = allMin; }
  if (base === null && !sub) resize();
  hud();
}
function viewIds() { return focus ? (focus.type === 'id' ? [focus.id] : focus.ids) : null; }
function buildSamples() {
  const key = (!focus ? 'all' : focus.type === 'id' ? 'p' + focus.id : 'w' + focus.addr) + '@' + tMin + '-' + tMax;
  if (sampleCache[key]) { viewSamples = sampleCache[key]; return; }
  const ids = viewIds(), S = 360, out = [], n = ids ? ids.length : N;
  for (let i = 0; i <= S; i++) { const tt = tMin + (tMax - tMin) * i / S, c = [0, 0, 0];
    if (ids) { for (const id of ids) { const s = stageAt(D.tok[id - 1], tt)[0]; if (s >= 0) c[s]++; } } else { for (const a of D.tok) { const s = stageAt(a, tt)[0]; if (s >= 0) c[s]++; } }
    out.push(c); }
  viewSamples = sampleCache[key] = { s: out, n };
}
const KIND = ['', 'Thirsty · fading', 'Wilting', 'Critical'];
function eventsOf(id) {
  const a = D.tok[id - 1], row = tiles.art[id - 1]; let pc = 0; const out = [{ k: 'mint', t: a[0], label: 'Minted as a Seed', ai: row[0] }];
  for (let k = 1; k < a.length; k += 2) {
    const kind = a[k];
    if (kind === 1) pc++;
    const p = kind === 1 ? row[1 + pc] : null;
    const steps = p ? Array.from(p.t, (tt, q) => ({ t: tt, ai: p.c[q] >> 2, kind: p.c[q] & 3 })) : null;
    out.push({ k: ['', 'plant', 'reset', 'spirit'][kind], t: a[k + 1], ai: kind === 1 ? (steps && steps.length ? steps[0].ai : -1) : kind === 2 ? row[0] : row[1], steps,
      label: kind === 1 ? 'Planted · first water' : kind === 2 ? 'Back to a Seed · reset when it changed hands' : 'Became a Spirit' });
  }
  return out;
}
function thumb(ai, sc = 1) {
  if (ai == null || ai < 0) return '<i class="tl-th" style="--sc:' + sc + '"></i>';
  const T = tiles, n = (ai / T.per) | 0, li = ai % T.per;
  return '<i class="tl-th" style="--sc:' + sc + ';background-image:url(' + sheetUrl(n) + ');background-size:' + T.cols * T.w * sc + 'px auto;background-position:-' + (li % T.cols) * T.w * sc + 'px -' + Math.floor(li / T.cols) * T.h * sc + 'px"></i>';
}
function growRow(e) {
  const st = e.steps; if (!st || st.length < 2) return '';
  const end = e.end;
  const grew = st.filter((x) => x.kind === 0).length - 1;
  return '<div class="tl-grow" role="group" aria-label="Growth steps"><span class="tl-grow-h">' + (grew > 0 ? grew + ' growth step' + (grew === 1 ? '' : 's') : 'Fades') + ' · tap one to jump</span><div class="tl-strip">' +
    st.slice(1).map((x) => '<button type="button" data-t="' + x.t + '" data-kind="' + x.kind + '" title="' + (KIND[x.kind] || 'Growth step') + ' · ' + fmt(x.t) + '">' + thumb(x.ai, 0.7) + '<time>' + fmtD(x.t) + '</time>' + (x.kind ? '<em>' + (x.kind === 1 ? 'thirsty' : x.kind === 2 ? 'wilting' : 'critical') + '</em>' : '') + '</button>').join('') + '</div></div>';
}
function renderFocus() {
  const el = $('#tlFocus', root); if (!focus) { el.hidden = true; return; }
  el.hidden = false;
  if (focus.type === 'id') {
    const ev = eventsOf(focus.id), now = stageAt(D.tok[focus.id - 1], tMax)[0];
    el.innerHTML = `<div class="tl-fhead"><b>Pocket #${focus.id}</b><span class="tl-pill" data-s="${now}">${NAME[now]} today</span><button type="button" class="tl-x" data-clear aria-label="Stop following">×</button></div>
      <ol class="tl-events">${ev.map((e) => `<li data-k="${e.k}"><button type="button" data-t="${e.t}">${thumb(e.ai)}<span>${e.label}</span><time>${fmt(e.t)}</time></button>${growRow(e)}</li>`).join('')}</ol>
      <p class="tl-fnote">Each picture is how this Pocket looked then, step by step as it was watered. Tap a moment to jump there.</p>`;
  } else {
    const c = [0, 0, 0]; for (const id of focus.ids) c[stageAt(D.tok[id - 1], tMax)[0]]++;
    const short = focus.addr.slice(0, 6) + '…' + focus.addr.slice(-4);
    el.innerHTML = `<div class="tl-fhead"><b>${short}</b><span class="tl-pill">${focus.ids.length} Pocket${focus.ids.length === 1 ? '' : 's'}</span><button type="button" class="tl-x" data-clear aria-label="Stop following">×</button></div>
      <p class="tl-fnote">Today: ${c[0]} Seed${c[0] === 1 ? '' : 's'} · ${c[1]} Plant${c[1] === 1 ? '' : 's'} · ${c[2]} Spirit${c[2] === 1 ? '' : 's'}. Held by this wallet now.</p>
      <div class="tl-ids">${focus.ids.slice(0, 120).map((id) => `<button type="button" data-id="${id}" data-s="${stageAt(D.tok[id - 1], tMax)[0]}">#${id}</button>`).join('')}${focus.ids.length > 120 ? `<span>+${focus.ids.length - 120} more</span>` : ''}</div>`;
  }
  el.querySelector('[data-clear]').addEventListener('click', () => setFocus(null, true));
  // mark the step the Pocket is on right now in its own timeline
  if (focus.type === 'id') { let cur = null; el.querySelectorAll('[data-t]').forEach((b) => { if (Number(b.dataset.t) <= t) cur = b; }); if (cur) cur.classList.add('now'); }
  el.querySelectorAll('[data-t]').forEach((b) => b.addEventListener('click', () => { pause(); setT(Number(b.dataset.t) + 1, true); }));
  el.querySelectorAll('[data-id]').forEach((b) => b.addEventListener('click', () => setFocus(b.dataset.id, true)));
}

// ------------------------------------------------------------------------------------------------ share image + clip
function cardTitle() { return sub && focus ? (focus.type === 'id' ? 'Pocket #' + focus.id : focus.ids.length + (focus.ids.length === 1 ? ' Pocket' : ' Pockets')) : 'Garden'; }
function cardCounts() { const c = [0, 0, 0]; if (sub && focus) { for (const id of viewIds()) { const s = stageAt(D.tok[id - 1], t)[0]; if (s >= 0) c[s]++; } } else for (let s = 0; s < 3; s++) c[s] = counts[s]; return c; }
function composeCard(c, w, h, opts = {}) {
  c.fillStyle = '#120b07'; c.fillRect(0, 0, w, h);
  const glow = c.createRadialGradient(w * 0.3, h * 0.5, 0, w * 0.3, h * 0.5, w * 0.7); glow.addColorStop(0, 'rgba(233,165,90,.14)'); glow.addColorStop(1, 'rgba(0,0,0,0)'); c.fillStyle = glow; c.fillRect(0, 0, w, h);
  const gw = opts.square ? Math.round(w * 0.9) : Math.round((h - 80) * 1.25), gh = Math.round(gw * 0.8), sq = gw, gx = opts.square ? Math.round((w - gw) / 2) : 40, gy = opts.square ? Math.round(h * 0.2) : Math.round((h - gh) / 2);
  c.save(); c.beginPath(); c.roundRect(gx, gy, gw, gh, 18); c.clip(); c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high'; if (sub && focus && focus.type === 'id' && SL) {   // one Pocket: crop the canvas to its picture so it fills the card, with little dead space
      const rc = rectOf(SL.ids[0]), k = Math.max(gw / rc[2], gh / rc[3]);
      c.imageSmoothingEnabled = false;
      c.drawImage(cv, rc[0], rc[1], rc[2], rc[3], gx + (gw - rc[2] * k) / 2, gy + (gh - rc[3] * k) / 2, rc[2] * k, rc[3] * k);
    } else { c.imageSmoothingEnabled = true; c.imageSmoothingQuality = 'high'; c.drawImage(cv, gx, gy, gw, gh); }
    c.restore();
  c.strokeStyle = 'rgba(255,236,210,.14)'; c.lineWidth = 2; c.beginPath(); c.roundRect(gx, gy, gw, gh, 18); c.stroke();
  const serif = '"Fraunces", Georgia, serif', sans = '"Inter", system-ui, sans-serif', cc = cardCounts();
  if (opts.square) {
    c.fillStyle = '#f3e6cf'; c.font = '700 ' + Math.round(w * 0.05) + 'px ' + serif; c.textBaseline = 'alphabetic';
    c.fillText(cardTitle() + ' Timelapse', gx, gy - w * 0.035);
    c.textAlign = 'right'; c.fillStyle = '#e9a55a'; c.font = '600 ' + Math.round(w * 0.024) + 'px ' + sans;
    c.fillText(t < 0 ? 'Before mint' : fmt(t), gx + sq, gy - w * 0.04); c.textAlign = 'left';
    const y = gy + gh + w * 0.06; let x = gx;
    c.font = '600 ' + Math.round(w * 0.026) + 'px ' + sans;
    for (let s = 0; s < 3; s++) { c.fillStyle = [COL.seed, COL.plant, COL.spirit][s]; c.beginPath(); c.arc(x + 8, y - w * 0.009, w * 0.009, 0, Math.PI * 2); c.fill(); c.fillStyle = '#f3e6cf'; const tx = cc[s].toLocaleString() + ' ' + NAME[s] + 's'; c.fillText(tx, x + 24, y); x += c.measureText(tx).width + w * 0.04; }
    c.fillStyle = '#b59c7d'; c.font = '500 ' + Math.round(w * 0.02) + 'px ' + sans; c.fillText('Pocket Viewer · pocketviewer.garden', gx, y + w * 0.038);
    return;
  }
  const tx = gx + gw + 48, tw = w - tx - 48;
  c.fillStyle = '#e9a55a'; c.font = '600 20px ' + sans; c.fillText('POCKET VIEWER', tx, 96);
  c.fillStyle = '#f3e6cf'; c.font = '700 54px ' + serif; c.fillText(cardTitle(), tx, 160); c.fillText('Timelapse', tx, 218);
  c.fillStyle = '#b59c7d'; c.font = '500 22px ' + sans; c.fillText(t < 0 ? 'Before mint' : fmt(t), tx, 262); c.fillText(t < 0 ? '' : 'Day ' + (sub && focus ? Math.floor((t - tMin) / DAY) + 1 : dayN(t)) + ' since mint', tx, 292);
  let y = 360;
  for (let s = 0; s < 3; s++) {
    c.fillStyle = [COL.seed, COL.plant, COL.spirit][s]; c.beginPath(); c.arc(tx + 9, y - 9, 8, 0, Math.PI * 2); c.fill();
    c.fillStyle = '#f3e6cf'; c.font = '700 34px ' + serif; const num = cc[s].toLocaleString(), nw = c.measureText(num).width; c.fillText(num, tx + 30, y);
    c.fillStyle = '#b59c7d'; c.font = '500 20px ' + sans; c.fillText(NAME[s] + 's', tx + 30 + nw + 12, y); y += 56;
  }
  const bw = tw, by = y + 4; let bx = tx;
  for (let s = 0; s < 3; s++) { const ww = bw * cc[s] / Math.max(1, cc[0] + cc[1] + cc[2]); c.fillStyle = [COL.seed, COL.plant, COL.spirit][s]; c.fillRect(bx, by, ww, 10); bx += ww; }
  c.fillStyle = '#7d6550'; c.font = '500 18px ' + sans; c.fillText('pocketviewer.garden/#/timelapse', tx, h - 52);
}
function out(html) { const el = $('#tlOut', root); el.innerHTML = html; el.hidden = !html; }
async function shareImage() {
  if (!D) return;
  const c = document.createElement('canvas'); c.width = 1200; c.height = 675;
  composeCard(c.getContext('2d'), 1200, 675, { src: base || cv });
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const name = 'pocket-garden-timelapse-day-' + Math.max(1, dayN(t)) + '.png';
  const url = URL.createObjectURL(blob);
  out(`<img src="${url}" alt="Share image of the garden on this day"><div class="tl-row"><a class="tl-btn" href="${url}" download="${name}">Download PNG</a>${navigator.canShare ? '<button type="button" class="tl-btn ghost" id="tlShareImg">Share</button>' : ''}</div>`);
  $('#tlShareImg', root)?.addEventListener('click', () => { const f = new File([blob], name, { type: 'image/png' }); if (navigator.canShare({ files: [f] })) navigator.share({ files: [f], title: 'Garden Timelapse' }).catch(() => {}); });
}
let clipUrl = null;   // kept alive until the next clip or share image replaces it (revoking early breaks saving on Safari/iOS)
function pickMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  // MP4 (H.264) first: iPhone/Mac Photos, QuickTime and X handle .mp4 cleanly but often reject .webm
  for (const m of ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']) if (MediaRecorder.isTypeSupported?.(m)) return m;
  return '';
}
function showClip(blob, type) {
  const ext = type.includes('mp4') ? 'mp4' : 'webm';
  if (clipUrl) URL.revokeObjectURL(clipUrl);
  const url = clipUrl = URL.createObjectURL(blob), name = 'pocket-garden-timelapse.' + ext;
  const file = new File([blob], name, { type });
  let canShareFile = false; try { canShareFile = !!navigator.canShare && navigator.canShare({ files: [file] }); } catch {}
  const mb = (blob.size / 1048576).toFixed(1);
  out(`<div class="tl-ready"><div class="tl-ready-h"><b>Clip ready</b><span>${ext.toUpperCase()} · ${mb} MB</span><button type="button" class="tl-x" id="tlClipX" aria-label="Dismiss clip">×</button></div>` +
    `<video src="${url}" controls playsinline loop muted></video>` +
    `<div class="tl-row">${canShareFile ? '<button type="button" class="tl-btn" id="tlShareVid">Save / Share clip</button>' : ''}<a class="tl-btn${canShareFile ? ' ghost' : ''}" id="tlDlVid" href="${url}" download="${name}">Download clip</a></div>` +
    `<p class="tl-note tl-ready-tip">${canShareFile ? 'Tap Save / Share clip, then choose Save Video.' : 'If the download does not start, press and hold the video (or right-click it) and choose Save.'}</p></div>`);
  $('#tlShareVid', root)?.addEventListener('click', () => { navigator.share({ files: [file], title: 'Garden Timelapse' }).catch(() => {}); });
  $('#tlClipX', root)?.addEventListener('click', () => out(''));
}
function recordClip() {
  if (!D || rec) return;
  const mime = pickMime(), c = document.createElement('canvas');
  if (mime === null || !c.captureStream) { out('<p class="tl-err">Clip recording is not supported in this browser. Try Chrome, Edge, Firefox or a recent Safari, or use Share image.</p>'); return; }
  c.width = 1080; c.height = 1080;
  const stream = c.captureStream(30); let mr;
  try { mr = new MediaRecorder(stream, mime ? { mimeType: mime, videoBitsPerSecond: 4e6 } : { videoBitsPerSecond: 4e6 }); }
  catch { try { mr = new MediaRecorder(stream); } catch { out('<p class="tl-err">Clip recording is not supported in this browser. Try Chrome, Edge, Firefox or a recent Safari, or use Share image.</p>'); return; } }
  const chunks = []; mr.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  // whole story in about 14 s plus the slow mint and first Spirit moments
  rec = { c, cx: c.getContext('2d'), mr, speed: (tMax - tMin) / 14 / BASE_RATE, endAt: null };
  mr.onerror = () => { if (rec && rec.mr === mr) { rec = null; playing = false; pause(); } if (root) { $('#tlRecBadge', root).hidden = true; $('#tlClip', root).disabled = false; } out('<p class="tl-err">Recording failed in this browser. Please try again, or use Share image.</p>'); };
  mr.onstop = () => {
    const type = ((mr.mimeType || mime || (chunks[0] && chunks[0].type) || 'video/webm').split(';')[0]) || 'video/webm';
    const blob = new Blob(chunks, { type });
    if (!blob.size) { out('<p class="tl-err">The clip came out empty. Please try recording again.</p>'); return; }
    showClip(blob, type);
  };
  out(`<p class="tl-note">Recording ${sub && focus ? (focus.type === 'id' ? 'Pocket #' + focus.id : 'this wallet') : 'the whole garden'}, about 20 seconds…</p>`);
  $('#tlRecBadge', root).hidden = false; $('#tlClip', root).disabled = true;
  momentDone = false; mintToast = false; setT(tMin, true); mr.start(250); playing = true; $('#tlPlay', root).innerHTML = ICON.pause; $('#tlPlay', root).setAttribute('aria-label', 'Pause'); last = performance.now(); kick();
}
function recFrame(now) {
  composeCard(rec.cx, 1080, 1080, { square: true });
  if (rec.endAt && now > rec.endAt) {
    const r = rec; rec = null; r.mr.stop(); playing = false; pause();
    if (root) { $('#tlRecBadge', root).hidden = true; $('#tlClip', root).disabled = false; }
  }
}

// ------------------------------------------------------------------------------------------------ open / close
export async function openTimelapse(c, arg) {
  ctx = c; root = document.getElementById('timelapse'); const my = ++opened;
  if (!root.querySelector('.tl-shell')) { paintShell(); }
  try { await loadAll(); } catch { if (my === opened && root) root.innerHTML = '<p class="bn-err">Could not load the timelapse. <a href="#/soil">Back to Pocket Viewer</a></p>'; return; }
  if (my !== opened || !root) return;
  for (let i = 0; i < 40 && !ctx.byId().size; i++) await new Promise((r) => setTimeout(r, 100));
  if (!art) { art = true; prep(); t = tMin; stage.fill(-2); aidx.fill(-9); counts = [0, 0, 0]; update('jump'); }
  $('#tlBusy', root)?.remove();
  resize(); hud(); loadRest(); syncModes();
  if (arg) setFocus(arg, false); else if (focus) setFocus(null, false);
  if (!openTimelapse.auto) { openTimelapse.auto = true; setTimeout(() => { if (root && !playing && t <= tMin) play(); }, 600); }
}
export function closeTimelapse() {
  playing = false; if (raf) cancelAnimationFrame(raf); raf = 0;
  if (rec) { try { rec.mr.stop(); } catch {} rec = null; }
  ro?.disconnect(); ro = null;
  if (root) root.innerHTML = '';
  rest = null; root = null; base = null; cv = null; opened++; fx = []; moment = null; openTimelapse.auto = false;
  stage.fill(-2); aidx.fill(-9); counts = [0, 0, 0]; art = null; focus = null; focusSet = null; sub = false; SL = null; pending = null;
}
export const version = V;
