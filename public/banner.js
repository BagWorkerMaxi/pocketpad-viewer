// Pocket profile banners: a 1500×500 X header and a 400×400 profile picture, drawn on canvas
// from a Pocket's live atlas art and state, or from everything one wallet owns (owner field of
// the daily snapshot). No wallet connect, no paid APIs.
import { pocket, lin, rad, stars, FONTS, RHEX } from './meme-draw.js';

const HW = 1500, HH = 500, PW = 400, PH = 400;
const IMG = 'https://api.pocketpad.io/img/pocket';
const SIDE = 140; // keep type clear of mobile side crop
const AVATAR = { cx: 210, cy: 500, r: 188 }; // X's profile photo overlap (bottom-left)

const STYLES = {
  ink: {
    label: 'Ink',
    a: '#20140d', b: '#0c0806', glow: 'rgba(233,165,90,.22)',
    ink: '#f3e6cf', muted: '#b59c7d', faint: '#8a7058', accent: '#e9a55a',
    line: 'rgba(243,230,207,.16)', star: '#fff3d6', grain: 'rgba(255,230,200,.05)',
  },
  paper: {
    label: 'Paper',
    a: '#f6f0e3', b: '#e4d6bf', glow: 'rgba(255,255,255,.55)',
    ink: '#2a1c13', muted: '#7a624c', faint: '#9a826c', accent: '#b56a2e',
    line: 'rgba(42,28,19,.12)', star: '#fff', grain: 'rgba(40,20,8,.04)',
  },
  dusk: {
    label: 'Dusk',
    a: '#1b1634', b: '#0c0a18', glow: 'rgba(242,198,107,.18)',
    ink: '#f4efff', muted: '#b7b0d4', faint: '#8c86ab', accent: '#f2c66b',
    line: 'rgba(244,239,255,.14)', star: '#efe8ff', grain: 'rgba(220,210,255,.06)',
  },
};

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const attr = (p, names, name) => {
  const k = names.indexOf(name); if (k < 0 || !p?.a) return undefined;
  const f = p.a.find((x) => x[0] === k); return f ? f[1] : undefined;
};

let A = null, root = null, styleKey = 'ink', currentId = null, night = false, dirty = 0;
let mode = 'pocket', walletAddr = null, walletBad = null;
let showWalletInfo = false, showNames = false; // wallet-banner toggles, both off by default (pure art)

const RAR = ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'One of One'];
const WALLET_MAX = 100;
const DENSE_FROM = 30; // above this the text moves into a top band so the grid can be wide and dense
// Safe area for tiles: outside the side strips mobile crops (8% = 120 px) and clear of X's profile-photo
// circle. GUIDE is the dashed guide drawn on the page (left 2.7%, width 22.3%, pushed down 46%); AVATAR is the
// slightly larger overlap used before. We avoid whichever reaches further, plus a small margin.
const GUIDE = { cx: 207.75, cy: 486.65, r: 167.25 };
const SAFE_MARGIN = 12;
const SAFE_L = 120, SAFE_R = 1380;
const GRID_TOP = 20, GRID_BOTTOM = 488; // grids (7+) start near the top now that the top text line is gone
const ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const shortAddr = (a) => a.slice(0, 6) + '…' + a.slice(-4);
const plural = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? one : (many || one + 's')}`;

// What did they type? A Pocket number, a 0x wallet, or something we can explain.
function parseQuery(raw) {
  const v = String(raw ?? '').trim();
  if (!v) return { kind: 'empty' };
  if (/^#?\d{1,4}$/.test(v)) {
    const n = Number(v.replace('#', ''));
    return n >= 1 && n <= 2500 ? { kind: 'pocket', id: n } : { kind: 'bad', msg: 'Type a Pocket number from 1 to 2500, or a wallet address that starts with 0x.' };
  }
  if (ADDR_RE.test(v)) return { kind: 'wallet', addr: v.toLowerCase() };
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(v)) return { kind: 'bad', msg: 'That looks like a Solana address. Pockets live on Robinhood Chain, so paste the 0x… address of the wallet that owns them.' };
  if (/^0x/i.test(v)) return { kind: 'bad', msg: 'That address is not valid. A wallet address is 0x followed by 40 letters and numbers.' };
  return { kind: 'bad', msg: 'Type a Pocket number from 1 to 2500, or a wallet address that starts with 0x.' };
}

// Stage only. Banners leave out the watering clock and any thirsty countdown.
function stageOf(p) {
  if (p.seg === 'reveal') {
    const rank = p.rk != null ? `Rank ${Number(p.rk).toLocaleString('en-US')}` : '';
    return { k: 'spirit', label: 'Spirit', line: rank };
  }
  if (p.seg === 'seed') return { k: 'seed', label: 'Seed', line: 'In the soil' };
  return { k: 'plant', label: 'Plant', line: 'In the garden' };
}

function info(id) {
  const p = A.byId().get(id); if (!p) return null;
  const names = A.traitNames();
  const st = stageOf(p);
  const traits = [];
  if (p.seg === 'reveal') {
    const body = attr(p, names, 'Body'), tier = attr(p, names, 'Tier') || p.s?.tier;
    if (tier) traits.push(tier);
    if (body) traits.push(`${body} body`);
  } else if (p.rarity) traits.push(p.rarity);
  const title = p.seg === 'reveal' ? (p.s?.name || `Pocket #${p.i}`) : (p.kind || `Pocket #${p.i}`);
  return { id: p.i, p, st, traits, title, rarity: p.rarity, night };
}

const imgCache = new Map(), cropCache = new Map();
function loadImg(src) {
  if (!imgCache.has(src)) imgCache.set(src, new Promise((res) => {
    const im = new Image(); im.decoding = 'async';
    im.onload = () => res(im);
    im.onerror = () => { imgCache.delete(src); res(null); };
    im.src = src;
  }));
  return imgCache.get(src);
}
async function spriteOf(id, useNight) {
  const p = A.byId().get(id), at = A.atlas(), sg = at?.segments?.[p.seg], c = sg?.cells?.[id];
  const crop = async (n) => {
    const key = `${p.seg}:${id}:${n}:${c[4]}`;
    if (cropCache.has(key)) return cropCache.get(key);
    const file = n ? sg.night : sg.day;
    const im = await loadImg(`/atlas/${file}?v=${at.v}`); if (!im) return null;
    const cv = document.createElement('canvas'); cv.width = c[2]; cv.height = c[3];
    cv.getContext('2d').drawImage(im, c[0], c[1], c[2], c[3], 0, 0, c[2], c[3]);
    cropCache.set(key, cv); return cv;
  };
  if (c && c[4] === p.c && (!useNight || c[5])) { const cv = await crop(useNight); if (cv) return cv; }
  if (p.c) {
    const im = await loadImg(`/api/img?id=${id}&kind=sprite&stem=${encodeURIComponent(p.c)}${useNight ? '&night=1' : ''}`)
      || await loadImg(`${IMG}/${id}/sprite/${p.c}${useNight ? '-night' : ''}.png`);
    if (im) return im;
  }
  if (c) return crop(false);
  return null;
}

function grain(x, w, h, col, seed) {
  x.save(); x.fillStyle = col;
  for (let i = 0; i < 1400; i++) {
    const n = Math.imul(seed + i * 2654435761, 1597334677) >>> 0;
    const px = n % w, py = (n >>> 12) % h, a = ((n >>> 24) & 15) / 15;
    x.globalAlpha = 0.04 + a * 0.08;
    x.fillRect(px, py, 1 + (n & 1), 1);
  }
  x.restore();
}

function fillBg(x, w, h, st, seed) {
  x.fillStyle = lin(x, 0, 0, 0, h, [[0, st.a], [1, st.b]]);
  x.fillRect(0, 0, w, h);
  x.fillStyle = rad(x, w * 0.72, h * 0.55, 20, Math.max(w, h) * 0.7, [[0, st.glow], [1, 'rgba(0,0,0,0)']]);
  x.fillRect(0, 0, w, h);
  if (st.label === 'Dusk' || st.label === 'Ink') stars(x, seed, Math.round(w / 28), 0, 0, w, h * 0.7, st.star);
  grain(x, w, h, st.grain, seed);
}

function font(fam, weight, size) { return `${weight} ${size}px ${FONTS[fam] || fam}`; }

function drawHeader(x, I, st) {
  x.save();
  x.clearRect(0, 0, HW, HH);
  fillBg(x, HW, HH, st, I.id * 9 + 3);

  // Art lives on the right, clear of the photo overlap and the side crop.
  const artX = 1120, artBase = 455, artH = 390;
  if (I.sprite) {
    pocket(x, I, artX, artBase, artH, { shadow: true, shadowCol: 'rgba(0,0,0,.28)', maxW: 620 });
  }

  // No site name, URL or credit is drawn on the exported images.
  const left = SIDE, top = 116, textW = 720;
  x.fillStyle = st.muted;
  x.font = font('sans', 600, 28);
  const idText = '#' + I.id;
  x.fillText(idText, left, top);
  drawnText.push(idText);
  const idW = x.measureText(idText).width;

  x.fillStyle = st.ink;
  x.font = font('serif', 600, I.title.length > 18 ? 64 : 76);
  const nameY = top + 92;
  // Shrink the title if it would collide with the art.
  let title = I.title;
  let size = I.title.length > 18 ? 64 : 76;
  x.font = font('serif', 600, size);
  while (size > 40 && x.measureText(title).width > textW) { size -= 2; x.font = font('serif', 600, size); }
  x.fillText(title, left, nameY);
  drawnText.push(title);

  const meta = [I.st.label, I.st.line, ...I.traits].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i);
  x.font = font('sans', 500, 30);
  x.fillStyle = st.muted;
  const metaText = meta.join('  ·  ');
  let mSize = 30;
  x.font = font('sans', 500, mSize);
  while (mSize > 18 && x.measureText(metaText).width > textW) { mSize -= 1; x.font = font('sans', 500, mSize); }
  x.fillText(metaText, left, nameY + 58);
  drawnText.push(metaText);

  if (I.rarity && RHEX[I.rarity]) {
    x.fillStyle = RHEX[I.rarity];
    // Sits after the Pocket number, never on top of the '#'.
    x.beginPath(); x.arc(left + idW + 20, top - 9, 7, 0, 7); x.fill();
  }

  x.restore();
}

function drawPfp(x, I, st) {
  x.save();
  x.clearRect(0, 0, PW, PH);
  fillBg(x, PW, PH, st, I.id * 13 + 7);
  x.fillStyle = rad(x, 200, 210, 10, 200, [[0, st.glow], [1, 'rgba(0,0,0,0)']]);
  x.fillRect(0, 0, PW, PH);

  // Stay inside the circle X will crop to (inset from the 400×400 square).
  if (I.sprite) {
    pocket(x, I, 200, 318, 268, { shadow: true, shadowCol: 'rgba(0,0,0,.3)', maxW: 268 });
  }

  x.fillStyle = st.muted;
  x.font = font('sans', 600, 22);
  x.textAlign = 'center';
  x.fillText('#' + I.id, 200, 362);
  drawnText.push('#' + I.id);
  x.restore();
}


// ---------- wallet banners ----------
function stageRank(p) { return p.seg === 'reveal' ? 2 : p.seg === 'plant' ? 1 : 0; }
// Rarest first, then the highest stage (spirit, plant, seed), then the better spirit rank, then the lower number.
function bestFirst(a, b) {
  const ra = Math.max(0, RAR.indexOf(a.rarity || 'Common')), rb = Math.max(0, RAR.indexOf(b.rarity || 'Common'));
  if (ra !== rb) return rb - ra;
  if (stageRank(a) !== stageRank(b)) return stageRank(b) - stageRank(a);
  const ka = a.rk ?? 1e9, kb = b.rk ?? 1e9;
  if (ka !== kb) return ka - kb;
  return a.i - b.i;
}
function walletInfo(addr) {
  const all = [...A.byId().values()].filter((p) => p.o && String(p.o).toLowerCase() === addr);
  all.sort(bestFirst);
  const counts = { spirit: 0, plant: 0, seed: 0 };
  for (const p of all) counts[p.seg === 'reveal' ? 'spirit' : p.seg === 'plant' ? 'plant' : 'seed']++;
  const shown = all.slice(0, WALLET_MAX).map((p) => info(p.i));
  return { addr, short: shortAddr(addr), total: all.length, shown, more: Math.max(0, all.length - WALLET_MAX), counts };
}
function countsLine(c) {
  return [c.spirit && plural(c.spirit, 'Spirit'), c.plant && plural(c.plant, 'Plant'), c.seed && plural(c.seed, 'Seed')].filter(Boolean).join('  ·  ');
}

// Best cell size for n items in a w×h box (cells are square-ish).

// Does a rect touch X's profile-photo zone (the dashed guide or the older, slightly larger overlap) + margin?
function hitsPhotoZone(x, y, w, h, margin = SAFE_MARGIN) {
  for (const c of [GUIDE, AVATAR]) {
    const r = c.r + margin;
    const nx = Math.min(Math.max(c.cx, x), x + w), ny = Math.min(Math.max(c.cy, y), y + h);
    if ((nx - c.cx) ** 2 + (ny - c.cy) ** 2 < r * r) return true;
  }
  return false;
}

// Lay n tiles in the box [x0,x1]×[y0,y1], skipping grid cells that touch the photo zone. Column-aligned, so the
// bottom rows simply start to the right of the circle. Picks the cell size, row count and offsets that make the
// tiles largest while fitting all n (best-first order: left to right, top to bottom).
function safeGrid(n, x0, y0, x1, y1, maxCell = 1e9) {
  const W = x1 - x0, H = y1 - y0;
  let best = null;
  for (let rows = 1; rows <= n; rows++) {
    const sMax = Math.min(H / rows, maxCell);
    for (let k = 0; k < 160; k++) {
      const s = sMax * (1 - k * 0.005);
      if (s < 20) break;
      let found = false;
      const cols = Math.floor(W / s + 1e-6);
      if (cols < 1) continue;
      const slackX = W - cols * s, slackY = H - rows * s;
      for (const fy of [0, 0.5, 1]) {
        const oy = y0 + slackY * fy;
        for (const fx of [0, 0.25, 0.5, 0.75, 1]) {
          const ox = x0 + slackX * fx;
          const rowList = [];
          let total = 0;
          for (let r = 0; r < rows; r++) {
            const y = oy + r * s, cells = [];
            for (let c = 0; c < cols; c++) {
              const x = ox + c * s;
              if (!hitsPhotoZone(x, y, s, s)) cells.push({ x, y, s });
            }
            rowList.push(cells); total += cells.length;
          }
          if (total >= n) {
            found = true;
            // prefer larger cells; on ties prefer top/left anchored and fuller rows
            if (!best || s > best.cell + 0.01) best = { cell: s, rows, cols, rowList, total };
          }
        }
      }
      if (found && best && best.cell >= s - 0.01) break;
    }
  }
  if (!best) return [];
  const out = [];
  for (const row of best.rowList) for (const c of row) { if (out.length < n) out.push(c); }
  out.rows = best.rows; out.cols = best.cols; out.cell = best.cell;
  out.rowCounts = best.rowList.map((r) => r.length);
  return out;
}

function gridFor(n, w, h, maxCell = 1e9) {
  let best = null;
  for (let rows = 1; rows <= n; rows++) {
    const cols = Math.ceil(n / rows), cell = Math.min(w / cols, h / rows, maxCell);
    if (!best || cell > best.cell + 0.5) best = { rows, cols, cell };
  }
  return best;
}
function rowSlots(n, g, x0, y0, w, h) {
  const out = []; const gw = g.cols * g.cell, gh = g.rows * g.cell;
  const ox = x0 + (w - gw) / 2, oy = y0 + (h - gh) / 2;
  for (let r = 0; r < g.rows; r++) {
    const inRow = Math.min(g.cols, n - r * g.cols); if (inRow <= 0) break;
    const rx = ox + (gw - inRow * g.cell) / 2;
    for (let c = 0; c < inRow; c++) out.push({ x: rx + c * g.cell, y: oy + r * g.cell, s: g.cell });
  }
  return out;
}

function fitText(x, text, fam, weight, size, minSize, maxW) {
  let sz = size; x.font = font(fam, weight, sz);
  while (sz > minSize && x.measureText(text).width > maxW) { sz -= 1; x.font = font(fam, weight, sz); }
  if (x.measureText(text).width > maxW) { // last resort: trim with an ellipsis
    let t = text; while (t.length > 3 && x.measureText(t + '…').width > maxW) t = t.slice(0, -1);
    return t + '…';
  }
  return text;
}


// Dense wallets: one slim line across the top (wallet, count, stage split, "+N more"), so the grid
// below can span the full width between the side crops. Sits well above X's profile-photo circle.
function drawWalletTopBand(x, Wd, st) {
  const y = 92;
  x.textAlign = 'left';
  let cx = SIDE;
  x.fillStyle = st.muted; x.font = font('sans', 600, 28);
  x.fillText(Wd.short, cx, y); drawnText.push(Wd.short);
  cx += x.measureText(Wd.short).width + 34;
  x.fillStyle = st.ink;
  const head = plural(Wd.total, 'Pocket');
  x.font = font('serif', 600, 60);
  x.fillText(head, cx, y + 4); drawnText.push(head);
  cx += x.measureText(head).width + 30;
  x.fillStyle = st.muted; x.font = font('sans', 500, 26);
  const meta = countsLine(Wd.counts);
  if (meta) { x.fillText(meta, cx, y); drawnText.push(meta); cx += x.measureText(meta).width + 30; }
  if (Wd.more > 0) {
    const label = `+${Wd.more.toLocaleString('en-US')} more`;
    x.font = font('sans', 700, 22);
    const tw = x.measureText(label).width, pw = tw + 32, ph = 40, py = y - 30;
    x.fillStyle = st.line; x.beginPath(); x.roundRect(cx, py, pw, ph, 20); x.fill();
    x.strokeStyle = st.faint; x.globalAlpha = 0.5; x.lineWidth = 1.5; x.stroke(); x.globalAlpha = 1;
    x.fillStyle = st.accent; x.fillText(label, cx + 16, y - 2); drawnText.push(label);
    cx += pw + 14;
    x.font = font('sans', 500, 20); x.fillStyle = st.faint;
    const sub = `Showing the best ${Wd.shown.length}`;
    if (cx + x.measureText(sub).width <= HW - SIDE) { x.fillText(sub, cx, y - 2); drawnText.push(sub); }
  }
}

function drawWalletHeader(x, Wd, st) {
  x.save();
  x.clearRect(0, 0, HW, HH);
  fillBg(x, HW, HH, st, parseInt(Wd.addr.slice(2, 8), 16) % 9973 + 5);

  const n = Wd.shown.length;
  lastGrid = null;
  tileRects = [];
  const dense = n > DENSE_FROM;
  const info = showWalletInfo; // shortened wallet, "N Pockets", stage split

  // ---- wallet info text (toggle "Wallet & count") ----
  if (info) {
    if (dense) {
      drawWalletTopBand(x, Wd, st);
    } else {
      // Left text column, as before the text was removed.
      const left = SIDE, top = 112;
      x.textAlign = 'left';
      x.fillStyle = st.muted; x.font = font('sans', 600, 28);
      x.fillText(Wd.short, left, top); drawnText.push(Wd.short);
      x.fillStyle = st.ink;
      const head = plural(Wd.total, 'Pocket');
      x.font = font('serif', 600, 76);
      x.fillText(head, left, top + 92); drawnText.push(head);
      const meta = countsLine(Wd.counts);
      x.fillStyle = st.muted;
      const mt = fitText(x, meta, 'sans', 500, 28, 18, 470);
      x.fillText(mt, left, top + 150); drawnText.push(mt);
    }
  }
  // "+N more" for wallets above the cap stays in every combination, top-right.
  if (Wd.more > 0 && !(info && dense)) {
    const label = `+${Wd.more.toLocaleString('en-US')} more`;
    x.font = font('sans', 700, 24);
    const tw = x.measureText(label).width, pw = tw + 36, ph = 44, px = SAFE_R - pw, py = 22;
    x.fillStyle = st.line; x.beginPath(); x.roundRect(px, py, pw, ph, 22); x.fill();
    x.strokeStyle = st.faint; x.globalAlpha = 0.5; x.lineWidth = 1.5; x.stroke(); x.globalAlpha = 1;
    x.fillStyle = st.accent; x.textAlign = 'left'; x.fillText(label, px + 18, py + 30); drawnText.push(label);
  }

  if (n <= 6) {
    drawFew(x, Wd, st, info);
  } else {
    // Grid of sprites on soft tiles. With wallet info on, keep the earlier art areas (right of the left
    // text column for 7-30, under the top band for dense); with it off, the whole safe area.
    let ax0, ax1, ay0, ay1;
    if (info && !dense) { ax0 = 600; ax1 = 1360; ay0 = 40; ay1 = 460; }
    else if (info && dense) { ax0 = SAFE_L; ax1 = SAFE_R; ay0 = 124; ay1 = 488; }
    else { ax0 = SAFE_L; ax1 = SAFE_R; ay0 = Wd.more > 0 ? 80 : GRID_TOP; ay1 = GRID_BOTTOM; }
    const slots = safeGrid(n, ax0, ay0, ax1, ay1);
    lastGrid = { dense, cols: slots.cols, rows: slots.rows, cell: Math.round((slots.cell || 0) * 10) / 10, tiles: slots.length, rowCounts: slots.rowCounts };
    const pad = Math.max(5, (slots.cell || 60) * 0.07);
    Wd.shown.forEach((I, i) => {
      const sl = slots[i]; if (!sl) return;
      tileRects.push({ x: sl.x + pad / 2, y: sl.y + pad / 2, w: sl.s - pad, h: sl.s - pad });
      x.fillStyle = st.line; x.globalAlpha = 0.55;
      x.beginPath(); x.roundRect(sl.x + pad / 2, sl.y + pad / 2, sl.s - pad, sl.s - pad, Math.min(18, sl.s * 0.16)); x.fill(); x.globalAlpha = 1;
      if (I.sprite) pocket(x, I, sl.x + sl.s / 2, sl.y + sl.s - pad * 1.4, sl.s - pad * 2.6, { shadow: false, maxW: sl.s - pad * 2.4 });
      if (I.rarity && RHEX[I.rarity] && I.rarity !== 'Common') { x.fillStyle = RHEX[I.rarity]; x.beginPath(); x.arc(sl.x + sl.s - pad - 6, sl.y + pad + 6, Math.max(3, sl.s * 0.04), 0, 7); x.fill(); }
    });
  }
  x.restore();
}

// Lowest y that is still clear of the photo zone (plus margin) for a rect spanning [x, x+w].
function photoZoneTop(x, w) {
  let top = HH;
  for (const c of [GUIDE, AVATAR]) {
    const r = c.r + SAFE_MARGIN;
    const nx = Math.min(Math.max(c.cx, x), x + w);
    const dx = Math.abs(nx - c.cx);
    if (dx < r) top = Math.min(top, c.cy - Math.sqrt(r * r - dx * dx));
  }
  return top;
}

// 1-6 Pockets, big. Horizontally centred across the safe width (or in the space right of the wallet text
// when "Wallet & count" is on). Vertically around the visual middle, moved up if needed so neither the
// sprites nor the labels (when "Names & numbers" is on) touch the photo zone.
function drawFew(x, Wd, st, info) {
  const n = Wd.shown.length;
  const labels = showNames;
  const x0 = info ? 660 : SAFE_L, x1 = info ? 1360 : SAFE_R;
  const W = x1 - x0;
  const cell = Math.min(W / n, n <= 2 ? 420 : n <= 4 ? 320 : 260);
  const total = cell * n, sx = x0 + (W - total) / 2;

  const nameSize = n === 1 ? 44 : n <= 3 ? 36 : 30;
  const idSize = 22;
  const labelH = labels ? 52 + 32 + 34 : 0; // name, #id · stage, rarity dot (dot centre at +108, +5 radius)
  const top = 18, bottomLimit = 488;
  // allowed bottom for the whole group (sprite + labels) given its horizontal span
  const zoneTop = photoZoneTop(sx + 6, total - 12);
  const bottom = Math.min(bottomLimit, zoneTop - 6);
  const avail = bottom - top;
  // sprite height: fill the space, capped so single Pockets don't get silly
  let sh = Math.min(avail - labelH - 10, n === 1 ? 380 : n <= 3 ? 340 : 300);
  const groupH = sh + labelH;
  // centre the group vertically in the banner, then clamp into [top, bottom]
  let gTop = (HH - groupH) / 2 - 6;
  gTop = Math.max(top, Math.min(gTop, bottom - groupH));
  const by = gTop + sh; // sprite baseline

  Wd.shown.forEach((I, i) => {
    const cx = sx + cell * i + cell / 2;
    tileRects.push({ x: sx + cell * i, y: gTop, w: cell, h: groupH });
    if (I.sprite) pocket(x, I, cx, by, sh, { shadow: true, shadowCol: 'rgba(0,0,0,.28)', maxW: cell - 24 });
    if (!labels) return;
    x.textAlign = 'center';
    x.fillStyle = st.ink;
    const nm = fitText(x, I.title, 'serif', 600, nameSize, 18, cell - 16);
    x.fillText(nm, cx, by + 52); drawnText.push(nm);
    x.fillStyle = st.muted;
    const line = fitText(x, `#${I.id}  ·  ${I.st.label}`, 'sans', 500, idSize, 14, cell - 14);
    x.fillText(line, cx, by + 84); drawnText.push(line);
    if (I.rarity && RHEX[I.rarity]) { x.fillStyle = RHEX[I.rarity]; x.beginPath(); x.arc(cx, by + 108, 5, 0, 7); x.fill(); }
  });
}

function drawWalletPfp(x, Wd, st) {
  x.save();
  x.clearRect(0, 0, PW, PH);
  fillBg(x, PW, PH, st, parseInt(Wd.addr.slice(2, 8), 16) % 9973 + 11);
  x.fillStyle = rad(x, 200, 200, 10, 200, [[0, st.glow], [1, 'rgba(0,0,0,0)']]);
  x.fillRect(0, 0, PW, PH);
  // Collage stays inside the circle X crops to.
  const n = Math.min(Wd.shown.length, 9); // small collage: the best nine, so each stays readable
  // With "Wallet & count" on, the earlier layout: smaller collage higher up, "N Pockets" beneath.
  const box = showWalletInfo ? 276 : 312, bx = (PW - box) / 2, by0 = showWalletInfo ? 40 : (PH - box) / 2;
  const g = n === 1 ? { rows: 1, cols: 1, cell: box } : n === 2 ? { rows: 1, cols: 2, cell: box / 2 } : gridFor(n, box, box);
  const side = Math.min(g.cell, box);
  const slots = rowSlots(n, { rows: g.rows, cols: g.cols, cell: side }, bx, by0, box, box);
  for (let i = 0; i < n; i++) {
    const I = Wd.shown[i], sl = slots[i];
    if (n > 1) { x.fillStyle = st.line; x.globalAlpha = 0.5; x.beginPath(); x.roundRect(sl.x + 3, sl.y + 3, sl.s - 6, sl.s - 6, 12); x.fill(); x.globalAlpha = 1; }
    if (I.sprite) {
      if (n === 1) pocket(x, I, 200, showWalletInfo ? 300 : 326, showWalletInfo ? 230 : 276, { shadow: true, shadowCol: 'rgba(0,0,0,.3)', maxW: showWalletInfo ? 230 : 276 });
      else pocket(x, I, sl.x + sl.s / 2, sl.y + sl.s - 6, sl.s - 14, { shadow: false, maxW: sl.s - 14 });
    }
  }
  if (showWalletInfo) {
    x.fillStyle = st.muted; x.font = font('sans', 600, 22); x.textAlign = 'center';
    const label = plural(Wd.total, 'Pocket');
    x.fillText(label, 200, 364); drawnText.push(label);
  }
  x.restore();
}

async function fontsReady() {
  try {
    await document.fonts.ready;
    await Promise.all([
      document.fonts.load('600 76px Fraunces'),
      document.fonts.load('600 28px Inter'),
      document.fonts.load('500 26px Inter'),
    ]);
  } catch {}
}

function canvas(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'); x.imageSmoothingEnabled = false;
  return { c, x };
}

let headerCv = null, pfpCv = null, lastGrid = null, tileRects = [];
let drawnText = [];

async function render() {
  if (!root) return;
  const tg = $('.bn-toggles', root); if (tg) tg.hidden = mode !== 'wallet';
  if (mode === 'wallet') return renderWallet();
  if (!currentId) return;
  setNote();
  const token = ++dirty;
  const base = info(currentId);
  const err = $('.bn-err', root);
  if (!base) {
    if (err) err.textContent = currentId ? `There is no Pocket #${currentId} in this garden.` : '';
    return;
  }
  if (err) err.textContent = '';
  if (A.refresh) { try { await A.refresh(currentId); } catch {} }
  if (token !== dirty) return;
  const I = info(currentId); if (!I) return;
  I.sprite = await spriteOf(currentId, night);
  if (token !== dirty) return;
  await fontsReady();
  if (token !== dirty) return;

  const st = STYLES[styleKey] || STYLES.ink;
  if (!headerCv) headerCv = canvas(HW, HH);
  if (!pfpCv) pfpCv = canvas(PW, PH);
  drawnText = [];
  drawHeader(headerCv.x, I, st);
  drawPfp(pfpCv.x, I, st);

  paintPreviews();
  setStageVisible(true);
  bindDownloads(`pocket-${I.id}`);
  window.__bannerExport = () => ({
    mode: 'pocket', id: I.id, style: styleKey, title: I.title, stage: I.st, traits: I.traits,
    meta: [I.st.label, I.st.line, ...I.traits].filter(Boolean).filter((v, i, q) => q.indexOf(v) === i).join('  ·  '),
    drawn: [...drawnText],
    header: { w: headerCv.c.width, h: headerCv.c.height, url: headerCv.c.toDataURL('image/png') },
    pfp: { w: pfpCv.c.width, h: pfpCv.c.height, url: pfpCv.c.toDataURL('image/png') },
  });
}


function setStageVisible(on) {
  const st = $('.bn-stage', root); if (st) st.hidden = !on;
  const e = $('.bn-empty', root); if (e) e.hidden = on;
}
function paintPreviews() {
  const hPrev = $('.bn-header', root), pSq = $('.bn-pfp-sq canvas', root), pRd = $('.bn-pfp-round canvas', root);
  if (hPrev) { const x = hPrev.getContext('2d'); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high'; x.clearRect(0, 0, hPrev.width, hPrev.height); x.drawImage(headerCv.c, 0, 0, hPrev.width, hPrev.height); }
  for (const el of [pSq, pRd]) {
    if (!el) continue;
    const x = el.getContext('2d'); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.clearRect(0, 0, el.width, el.height); x.drawImage(pfpCv.c, 0, 0, el.width, el.height);
  }
}
function setNote() {
  const n = $('.bn-note', root); if (!n) return;
  if (mode === 'wallet') {
    const at = A.snapAt && A.snapAt();
    const when = at ? new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }) + ', UTC' : 'the latest daily snapshot';
    n.textContent = `Ownership comes from the latest daily snapshot (${when}), so a Pocket that changed hands since then may not show yet. The art is each Pocket’s current stage. X keeps the file you upload and will not update it — download again when you want the latest.`;
  } else {
    n.textContent = 'These images are drawn in your browser from this Pocket’s current art and stage. X keeps the file you upload and will not update it if the Pocket changes stage — download again when you want the latest.';
  }
}

async function renderWallet() {
  const token = ++dirty;
  const err = $('.bn-err', root), emp = $('.bn-empty', root);
  setNote();
  if (walletBad) {
    if (err) err.textContent = walletBad;
    setStageVisible(false); if (emp) emp.hidden = true;
    window.__bannerExport = null; window.__bannerState = { mode: 'wallet', state: 'invalid' };
    return;
  }
  if (err) err.textContent = '';
  if (A.byId().size < 2000 && A.ready) { try { await Promise.race([A.ready(), new Promise((r) => setTimeout(r, 8000))]); } catch {} }
  if (token !== dirty) return;
  const Wd = walletInfo(walletAddr);
  if (!Wd.total) {
    setStageVisible(false);
    if (emp) { emp.hidden = false; emp.innerHTML = `<h2>No Pockets found</h2><p>${esc(shortAddr(walletAddr))} does not own any Pockets in the latest daily snapshot. Check the address, or try a wallet that holds one.</p>`; }
    window.__bannerExport = null; window.__bannerState = { mode: 'wallet', state: 'empty', short: shortAddr(walletAddr) };
    return;
  }
  const sprites = await Promise.all(Wd.shown.map((I) => spriteOf(I.id, night)));
  if (token !== dirty) return;
  Wd.shown.forEach((I, i) => { I.sprite = sprites[i]; });
  await fontsReady();
  if (token !== dirty) return;
  const st = STYLES[styleKey] || STYLES.ink;
  if (!headerCv) headerCv = canvas(HW, HH);
  if (!pfpCv) pfpCv = canvas(PW, PH);
  drawnText = [];
  drawWalletHeader(headerCv.x, Wd, st);
  drawWalletPfp(pfpCv.x, Wd, st);
  setStageVisible(true);
  paintPreviews();
  bindDownloads(`pocket-wallet-${walletAddr.slice(2, 8)}`);
  window.__bannerState = { mode: 'wallet', state: 'ready' };
  window.__bannerExport = () => ({
    mode: 'wallet', layout: n0(Wd), grid: lastGrid, tiles: tileRects.map((t) => ({ ...t })), addr: walletAddr, short: Wd.short, total: Wd.total, shown: Wd.shown.map((I) => I.id), shownN: Wd.shown.length, more: Wd.more, counts: Wd.counts,
    style: styleKey, drawn: [...drawnText],
    header: { w: headerCv.c.width, h: headerCv.c.height, url: headerCv.c.toDataURL('image/png') },
    pfp: { w: pfpCv.c.width, h: pfpCv.c.height, url: pfpCv.c.toDataURL('image/png') },
  });
}

function bindDownloads(base) {
  const mk = (sel, cv, name) => {
    const a = $(sel, root); if (!a || !cv) return;
    cv.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const prev = a.dataset.url; if (prev) URL.revokeObjectURL(prev);
      a.dataset.url = url; a.href = url; a.download = name;
    }, 'image/png');
  };
  mk('[data-dl=header]', headerCv.c, `${base}-header.png`);
  mk('[data-dl=pfp]', pfpCv.c, `${base}-pfp.png`);
}

function n0(Wd) { const n = Wd.shown.length; return n <= 6 ? 'few' : n <= DENSE_FROM ? 'side' : 'dense'; }
function setTarget(q) {
  // q: result of parseQuery. Sets mode + target, never throws.
  walletBad = null;
  if (q.kind === 'pocket') { mode = 'pocket'; currentId = q.id; walletAddr = null; }
  else if (q.kind === 'wallet') { mode = 'wallet'; walletAddr = q.addr; currentId = null; }
  else if (q.kind === 'bad') { mode = 'wallet'; walletAddr = null; currentId = null; walletBad = q.msg; }
  else { mode = 'pocket'; currentId = null; walletAddr = null; }
}
function go(q) {
  const target = q.kind === 'pocket' ? `#/banner/${q.id}` : `#/banner/${q.addr}`;
  if (location.hash !== target) location.hash = target;
  else { setTarget(q); render(); }
}

function paintShell() {
  root.innerHTML = `
    <div class="bn-shell">
      <div class="bn-bar">
        <form class="bn-go" autocomplete="off">
          <input name="id" type="text" inputmode="text" autocapitalize="off" autocorrect="off" spellcheck="false" maxlength="60" placeholder="Pocket number (1–2500) or 0x wallet" aria-label="Pocket number or wallet address">
          <button type="submit">Show</button>
        </form>
        <div class="bn-styles" role="group" aria-label="Background">
          <span>Background</span>
          ${Object.entries(STYLES).map(([k, v]) => `<button type="button" data-style="${k}" aria-pressed="${k === styleKey}">${esc(v.label)}</button>`).join('')}
        </div>
        <div class="bn-styles bn-toggles" role="group" aria-label="Show text" hidden>
          <span>Text</span>
          <button type="button" class="bn-toggle" data-toggle="info" role="switch" aria-checked="${showWalletInfo}"><i aria-hidden="true"></i>Wallet &amp; count</button>
          <button type="button" class="bn-toggle" data-toggle="names" role="switch" aria-checked="${showNames}"><i aria-hidden="true"></i>Names &amp; numbers</button>
        </div>
      </div>
      <p class="bn-err" role="status"></p>
      <p class="bn-note"></p>
      <div class="bn-empty" hidden></div>
      <div class="bn-stage">
        <div class="bn-block">
          <h2>Header · 1500×500</h2>
          <p class="hint">Important type stays out of the bottom-left, where X sits the profile photo, and clear of the sides that mobile may crop. The dashed circle is a guide — it is not in the download.</p>
          <div class="bn-header-wrap">
            <canvas class="bn-header" width="1500" height="500" aria-label="Header preview"></canvas>
            <div class="bn-guide" aria-hidden="true"><i class="crop"></i><i class="avatar"></i></div>
          </div>
          <p class="bn-guide-cap">Dashed circle: where the profile photo overlaps the header on X.</p>
          <div class="bn-actions"><a class="bn-dl" data-dl="header" href="#" download>Download header PNG</a></div>
        </div>
        <div class="bn-block">
          <h2>Profile picture · 400×400</h2>
          <p class="hint">X shows this as a circle. The download is a square, as X asks for.</p>
          <div class="bn-pfp-wrap">
            <div class="bn-pfp-pair">
              <figure class="bn-pfp-round"><canvas width="400" height="400" aria-label="Profile picture, as a circle"></canvas><figcaption>On X</figcaption></figure>
              <figure class="bn-pfp-sq"><canvas width="400" height="400" aria-label="Profile picture, square file"></canvas><figcaption>The file</figcaption></figure>
            </div>
            <div class="bn-actions"><a class="bn-dl" data-dl="pfp" href="#" download>Download profile picture PNG</a></div>
          </div>
        </div>
      </div>
      <p class="bn-foot">A free Almanac tool. Unofficial, not affiliated with Pocket Pad or X. <a href="#/soil">Back to the almanac</a></p>
    </div>`;
  const form = $('.bn-go', root), input = $('input', form);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const q = parseQuery(input.value);
    if (q.kind === 'empty') { $('.bn-err', root).textContent = 'Type a Pocket number from 1 to 2500, or a wallet address that starts with 0x.'; input.focus(); return; }
    if (q.kind === 'bad') { setTarget(q); render(); input.focus(); return; } // explain in place, keep the URL
    go(q);
  });
  root.querySelectorAll('.bn-styles [data-style]').forEach((b) => b.addEventListener('click', () => {
    styleKey = b.dataset.style;
    root.querySelectorAll('.bn-styles [data-style]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    render();
  }));
  root.querySelectorAll('.bn-toggle[data-toggle]').forEach((b) => b.addEventListener('click', () => {
    const on = b.getAttribute('aria-checked') !== 'true';
    b.setAttribute('aria-checked', String(on));
    if (b.dataset.toggle === 'info') showWalletInfo = on; else showNames = on;
    render();
  }));
}

export function openBanner(app, id) {
  A = app;
  root = document.getElementById('banner');
  if (!root) return;
  night = !!app.night?.();
  paintShell();
  const raw = id == null ? '' : String(id);
  const q = parseQuery(raw);
  setTarget(q);
  const input = $('input[name=id]', root);
  if (input && raw && q.kind !== 'empty') input.value = q.kind === 'pocket' ? String(q.id) : q.kind === 'wallet' ? q.addr : raw;
  setNote();
  const start = async () => {
    if (currentId || walletAddr || walletBad) await render();
    else if (input) input.focus();
    try { if (app.ready) await Promise.race([app.ready(), new Promise((r) => setTimeout(r, 8000))]); } catch {}
    if (currentId || walletAddr) await render();
  };
  start();
}

export function closeBanner() {
  dirty++;
  if (root) {
    root.querySelectorAll('a.bn-dl[data-url]').forEach((a) => { URL.revokeObjectURL(a.dataset.url); });
    root.innerHTML = '';
  }
  currentId = null; walletAddr = null; walletBad = null; mode = 'pocket';
  window.__bannerExport = null; window.__bannerState = null;
}
