// Dynamic 1200×630 Open Graph card for /w/world/<id>. Pure Node (zlib) — no paid services, no extra deps.
import { readFileSync } from 'fs';
import { gunzipSync, deflateSync } from 'zlib';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
import { API, SUPPLY } from '../lib/pp.js';
import { describeWorld } from '../lib/world-share.js';

const W = 1200, H = 630;
const here = dirname(fileURLToPath(import.meta.url));
const lib = join(here, '../lib');

let atlas, atlasMeta;
function loadAtlas() {
  if (atlas) return;
  atlasMeta = JSON.parse(readFileSync(join(lib, 'og-atlas.json'), 'utf8'));
  atlas = gunzipSync(readFileSync(join(lib, 'og-atlas.bin.gz')));
}

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}

function chunk(type, data) {
  const t = Buffer.from(type);
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(Buffer.concat([t, data])));
  return Buffer.concat([len, t, data, crc]);
}

function encodePng(px) {
  // px is Buffer of RGBA W*H*4. Write RGB (drop A after compositing).
  const raw = Buffer.alloc((W * 3 + 1) * H);
  for (let y = 0; y < H; y++) {
    const o = y * (W * 3 + 1);
    raw[o] = 0;
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4, d = o + 1 + x * 3;
      raw[d] = px[i]; raw[d + 1] = px[i + 1]; raw[d + 2] = px[i + 2];
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; ihdr[9] = 2; // 8-bit RGB
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 6 })), chunk('IEND', Buffer.alloc(0))]);
}

function mix(a, b, t) { return a + (b - a) * t; }
function lerpC(c1, c2, t) {
  return [
    mix(c1[0], c2[0], t) | 0,
    mix(c1[1], c2[1], t) | 0,
    mix(c1[2], c2[2], t) | 0,
  ];
}

function set(px, x, y, r, g, b, a = 255) {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 4;
  if (a >= 255) { px[i] = r; px[i + 1] = g; px[i + 2] = b; px[i + 3] = 255; return; }
  const u = a / 255, iu = 1 - u;
  px[i] = (px[i] * iu + r * u) | 0;
  px[i + 1] = (px[i + 1] * iu + g * u) | 0;
  px[i + 2] = (px[i + 2] * iu + b * u) | 0;
  px[i + 3] = 255;
}

function fillRect(px, x, y, w, h, c, a = 255) {
  const x0 = Math.max(0, x | 0), y0 = Math.max(0, y | 0);
  const x1 = Math.min(W, (x + w) | 0), y1 = Math.min(H, (y + h) | 0);
  for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) set(px, xx, yy, c[0], c[1], c[2], a);
}

function fillCircle(px, cx, cy, r, c, a = 255) {
  const r2 = r * r, x0 = Math.max(0, (cx - r) | 0), y0 = Math.max(0, (cy - r) | 0);
  const x1 = Math.min(W, (cx + r + 1) | 0), y1 = Math.min(H, (cy + r + 1) | 0);
  for (let y = y0; y < y1; y++) {
    const dy = y + 0.5 - cy, dy2 = dy * dy;
    for (let x = x0; x < x1; x++) {
      const dx = x + 0.5 - cx, d = dx * dx + dy2;
      if (d <= r2) {
        const edge = r - Math.sqrt(d);
        const aa = edge >= 1 ? a : Math.max(0, edge * a);
        if (aa > 0) set(px, x, y, c[0], c[1], c[2], aa);
      }
    }
  }
}

function roundedRect(px, x, y, w, h, r, c, a = 255) {
  const x0 = Math.max(0, Math.floor(x)), y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(W, Math.ceil(x + w)), y1 = Math.min(H, Math.ceil(y + h));
  const cx = x + w / 2, cy = y + h / 2, hw = w / 2 - r, hh = h / 2 - r;
  for (let yy = y0; yy < y1; yy++) {
    const dy = Math.abs(yy + 0.5 - cy) - hh;
    for (let xx = x0; xx < x1; xx++) {
      const dx = Math.abs(xx + 0.5 - cx) - hw;
      const d = Math.hypot(Math.max(dx, 0), Math.max(dy, 0)) + Math.min(Math.max(dx, dy), 0) - r;
      const aa = d >= 1 ? 0 : d <= 0 ? a : (1 - d) * a;
      if (aa > 0.5) set(px, xx, yy, c[0], c[1], c[2], aa);
    }
  }
}

function blitText(px, style, text, x, y, color, opts = {}) {
  loadAtlas();
  const glyphs = atlasMeta.styles[style];
  if (!glyphs) return 0;
  const maxW = opts.maxW ?? 1e9;
  const aw = atlasMeta.w;
  let cx = x;
  for (const ch of String(text)) {
    const g = glyphs[ch] || glyphs['?'] || glyphs[' '];
    if (!g) continue;
    if (cx + (g.adv || 0) - x > maxW) break;
    if (g.w && g.h) {
      const ox = (cx + (g.xo || 0)) | 0, oy = (y + (g.yo || 0)) | 0;
      for (let gy = 0; gy < g.h; gy++) {
        const sy = g.y + gy, dy = oy + gy;
        if (dy < 0 || dy >= H) continue;
        for (let gx = 0; gx < g.w; gx++) {
          const a = atlas[(sy * aw + (g.x + gx))];
          if (a) set(px, ox + gx, dy, color[0], color[1], color[2], (a * (opts.alpha ?? 1)) | 0);
        }
      }
    }
    cx += g.adv || g.w || 0;
  }
  return cx - x;
}

function measure(style, text) {
  loadAtlas();
  const glyphs = atlasMeta.styles[style];
  if (!glyphs) return 0;
  let w = 0;
  for (const ch of String(text)) {
    const g = glyphs[ch] || glyphs['?'] || glyphs[' '];
    w += g ? (g.adv || g.w || 0) : 0;
  }
  return w;
}

const INK = [28, 36, 22];
const INK_SOFT = [62, 76, 50];
const CREAM = [251, 239, 220];
const GOLD = [232, 186, 86];
const RARITY = {
  Common: [90, 122, 72],
  Uncommon: [48, 118, 168],
  Rare: [90, 74, 200],
  Epic: [164, 66, 188],
  Legendary: [196, 142, 24],
  'One of One': [210, 82, 40],
};

function paintScene(px) {
  // Warm golden-hour garden sky.
  const skyTop = [255, 214, 150], skyMid = [232, 196, 140], skyLow = [186, 168, 110];
  for (let y = 0; y < H; y++) {
    const t = y / (H - 1);
    const c = t < 0.45 ? lerpC(skyTop, skyMid, t / 0.45) : lerpC(skyMid, skyLow, (t - 0.45) / 0.55);
    for (let x = 0; x < W; x++) set(px, x, y, c[0], c[1], c[2], 255);
  }
  // Sun glow, upper right.
  fillCircle(px, 980, 150, 120, [255, 236, 180], 70);
  fillCircle(px, 980, 150, 64, [255, 244, 210], 160);
  fillCircle(px, 980, 150, 36, [255, 250, 230], 230);
  // Soft rolling hills.
  for (let x = 0; x < W; x++) {
    const h1 = 430 + Math.sin(x * 0.006 + 0.4) * 28 + Math.sin(x * 0.013) * 14;
    const h2 = 500 + Math.sin(x * 0.008 + 1.2) * 22 + Math.cos(x * 0.02) * 10;
    for (let y = h1 | 0; y < H; y++) {
      const t = Math.min(1, (y - h1) / 80);
      const c = lerpC([110, 140, 72], [58, 86, 44], t);
      const a = y < h1 + 1.5 ? 140 : 255;
      set(px, x, y, c[0], c[1], c[2], a);
    }
    for (let y = h2 | 0; y < H; y++) {
      const t = Math.min(1, (y - h2) / 90);
      const c = lerpC([72, 108, 52], [36, 58, 30], t);
      set(px, x, y, c[0], c[1], c[2], y < h2 + 1.5 ? 180 : 255);
    }
  }
  // A quiet pond disc, lower-left of the hills.
  fillCircle(px, 220, 560, 70, [90, 160, 190], 90);
  fillCircle(px, 220, 560, 48, [120, 186, 210], 110);
  // Soft vignette around the edges.
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < 18; x++) set(px, x, y, 20, 28, 16, ((18 - x) / 18) * 50);
    for (let x = W - 18; x < W; x++) set(px, x, y, 20, 28, 16, ((x - (W - 18)) / 18) * 50);
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < 14; y++) set(px, x, y, 20, 28, 16, ((14 - y) / 14) * 40);
    for (let y = H - 14; y < H; y++) set(px, x, y, 20, 28, 16, ((y - (H - 14)) / 14) * 60);
  }
}

export function paintCard(info) {
  const px = Buffer.alloc(W * H * 4);
  paintScene(px);
  // Frosted cream panel for typography, not a full-bleed white card.
  roundedRect(px, 48, 60, 820, 484, 32, [252, 245, 228], 226);

  blitText(px, 'small', 'POCKET WORLD', 92, 96, INK_SOFT);

  const ident = info.ok ? `#${info.id}` : '2,500';
  blitText(px, 'num', ident, 84, 128, INK, { maxW: 740 });

  let y = info.name ? 400 : 348;
  if (info.name) blitText(px, 'title', info.name, 92, 324, INK, { maxW: 720 });
  if (!info.ok) {
    blitText(px, 'title', 'Pockets in one garden', 92, 324, INK, { maxW: 720 });
    y = 400;
  }

  // Stage / rarity pills.
  let px0 = 92;
  const pills = info.ok ? [info.stage, info.rarity].filter(Boolean) : ['Every Pocket', 'No sign-in'];
  if (!pills.length && info.ok) pills.push('A Pocket in the garden');
  for (const label of pills) {
    const tw = measure('small', label);
    const col = RARITY[label] || INK_SOFT;
    const bw = tw + 40, bh = 42;
    roundedRect(px, px0, y, bw, bh, 21, col, 235);
    blitText(px, 'small', label, px0 + 20, y + 11, CREAM);
    px0 += bw + 12;
  }

  const footer = info.ok
    ? 'Roam a 3D garden of all 2,500 Pockets'
    : 'Tap a Pocket number. Walk the whole garden.';
  blitText(px, 'body', footer, 92, 486, INK_SOFT, { maxW: 740 });

  return encodePng(px);
}

const PNG_HEADERS = (secs = 600) => ({
  'content-type': 'image/png',
  'cache-control': `public, max-age=${secs}, s-maxage=${Math.max(secs, 3600)}, stale-while-revalidate=86400`,
});

export async function GET(request) {
  const u = new URL(request.url);
  const raw = (u.searchParams.get('id') || u.searchParams.get('world') || '').trim();
  const id = Number(raw);
  const valid = /^\d{1,4}$/.test(raw) && id >= 1 && id <= SUPPLY;

  let live = {};
  if (valid) {
    try {
      const r = await fetch(`${API}/pockets/pocket/${id}`, {
        headers: { 'user-agent': 'pocket-viewer share preview (unofficial fan viewer)' },
        signal: AbortSignal.timeout(5500),
      });
      if (r.ok) live = (await r.json()).pocket || {};
    } catch {}
  }

  const info = describeWorld(valid ? id : 0, live);
  const png = paintCard(info);
  const retry = valid && !live.tokenId && !live.lastWateredAt && !live.dead && !live.seed;
  return new Response(png, { headers: PNG_HEADERS(retry ? 60 : 1800) });
}
