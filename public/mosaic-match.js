// Photo mosaic: colour matching. Shared by the worker (normal path) and the page (fallback). Pure functions, no DOM.
export const T = 32;
const WL = 1.0, WC = 0.9; // Lab weights: lightness carries a face, colour carries the rest

const f = (t) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
const fi = (t) => (t * t * t > 216 / 24389 ? t * t * t : (116 * t - 16) / (24389 / 27));
const lin = (u) => { u /= 255; return u <= 0.04045 ? u / 12.92 : Math.pow((u + 0.055) / 1.055, 2.4); };
const enc = (u) => { u = u <= 0.0031308 ? 12.92 * u : 1.055 * Math.pow(u, 1 / 2.4) - 0.055; return Math.max(0, Math.min(255, Math.round(u * 255))); };
export function rgb2lab(r, g, b, o = [0, 0, 0]) {
  const R = lin(r), G = lin(g), B = lin(b);
  const x = f((0.4124564 * R + 0.3575761 * G + 0.1804375 * B) / 0.95047), y = f(0.2126729 * R + 0.7151522 * G + 0.072175 * B), z = f((0.0193339 * R + 0.119192 * G + 0.9503041 * B) / 1.08883);
  o[0] = 116 * y - 16; o[1] = 500 * (x - y); o[2] = 200 * (y - z); return o;
}
export function lab2rgb(L, a, b, o = [0, 0, 0]) {
  const y = (L + 16) / 116, x = y + a / 500, z = y - b / 200;
  const X = fi(x) * 0.95047, Y = fi(y), Z = fi(z) * 1.08883;
  o[0] = enc(3.2404542 * X - 1.5371385 * Y - 0.4985314 * Z); o[1] = enc(-0.969266 * X + 1.8760108 * Y + 0.041556 * Z); o[2] = enc(0.0556434 * X - 0.2040259 * Y + 1.0572252 * Z); return o;
}

// Backdrops a sprite can sit on. "Colour" gives a warm grey ramp plus muted hues, so any picture's tones and colours are reachable
// while the Pocket itself still carries the likeness. "Dark" and "Light" use one flat backdrop.
export function plateSet(mode) {
  if (mode === 'dark') return [lab2rgb(3, 2, 6)];
  if (mode === 'light') return [lab2rgb(92, 2, 9)];
  const out = [];
  for (const L of [2, 14, 28, 44, 60, 76, 88, 95]) out.push(lab2rgb(L, 2, L < 20 ? 6 : 7));
  for (const L of [34, 56, 76]) for (let h = 0; h < 360; h += 30) { const t = h * Math.PI / 180; out.push(lab2rgb(L, 30 * Math.cos(t), 30 * Math.sin(t))); }
  return out;
}

// Every (Pocket, backdrop) pair is a candidate tile. Its average colour is coverage * sprite colour + (1 - coverage) * backdrop,
// which is exactly what the canvas shows. Sorted by lightness so the search can stop early.
export function buildCandidates(meta, plates) {
  const n = meta.cov.length, P = plates.length, N = n * P;
  const L = new Float32Array(N), A = new Float32Array(N), B = new Float32Array(N), tile = new Uint16Array(N), plate = new Uint8Array(N);
  const tmp = [0, 0, 0], ord = new Uint32Array(N), key = new Float32Array(N);
  let q = 0;
  for (let k = 0; k < n; k++) {
    const cv = meta.cov[k] / 255, r = meta.rgb[k * 3], g = meta.rgb[k * 3 + 1], b = meta.rgb[k * 3 + 2];
    for (let p = 0; p < P; p++, q++) {
      rgb2lab(cv * r + (1 - cv) * plates[p][0], cv * g + (1 - cv) * plates[p][1], cv * b + (1 - cv) * plates[p][2], tmp);
      L[q] = tmp[0]; A[q] = tmp[1]; B[q] = tmp[2]; tile[q] = k; plate[q] = p; key[q] = tmp[0]; ord[q] = q;
    }
  }
  ord.sort((x, y) => key[x] - key[y]);
  const o = { n, N, L: new Float32Array(N), A: new Float32Array(N), B: new Float32Array(N), tile: new Uint16Array(N), plate: new Uint8Array(N) };
  for (let i = 0; i < N; i++) { const s = ord[i]; o.L[i] = L[s]; o.A[i] = A[s]; o.B[i] = B[s]; o.tile[i] = tile[s]; o.plate[i] = plate[s]; }
  return o;
}

// variety: 0 best match, 1 balanced, 2 max variety (each reuse of a Pocket costs a little colour accuracy). A Pocket never touches itself.
export function matchCells(c, lab, cols, rows, variety) {
  const n = cols * rows, out = new Uint16Array(n), pl = new Uint8Array(n), got = new Int32Array(n).fill(-1);
  const uses = new Uint16Array(c.n), pen = [0, 3, 12][variety] ?? 3;
  const order = new Uint32Array(n); for (let i = 0; i < n; i++) order[i] = i;
  let s = 1234567; const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  for (let i = n - 1; i > 0; i--) { const j = (rnd() * (i + 1)) | 0, t = order[i]; order[i] = order[j]; order[j] = t; }
  const { L, A, B, tile } = c, N = c.N, nb = new Int32Array(8);
  for (let oi = 0; oi < n; oi++) {
    const i = order[oi], r = (i / cols) | 0, cc = i - r * cols, tl = lab[i * 3], ta = lab[i * 3 + 1], tb = lab[i * 3 + 2];
    let m = 0;
    for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) {
      if (!dr && !dc) continue; const rr = r + dr, c2 = cc + dc;
      if (rr < 0 || c2 < 0 || rr >= rows || c2 >= cols) continue;
      const g = got[rr * cols + c2]; if (g >= 0) nb[m++] = g;
    }
    let a = 0, b = N; while (a < b) { const mid = (a + b) >> 1; if (L[mid] < tl) a = mid + 1; else b = mid; }
    let lo = a - 1, hi = a, best = Infinity, bi = 0;
    while (lo >= 0 || hi < N) {
      let q, dl;
      if (lo < 0) { q = hi++; dl = L[q] - tl; } else if (hi >= N) { q = lo--; dl = tl - L[q]; } else if (tl - L[lo] <= L[hi] - tl) { q = lo--; dl = tl - L[q]; } else { q = hi++; dl = L[q] - tl; }
      const d0 = WL * dl * dl; if (d0 >= best) break;
      const da = A[q] - ta, db = B[q] - tb; let cost = d0 + WC * (da * da + db * db);
      if (cost >= best) continue;
      const k = tile[q]; cost += pen * uses[k]; if (cost >= best) continue;
      let clash = false; for (let x = 0; x < m; x++) if (nb[x] === k) { clash = true; break; }
      if (clash) continue;
      best = cost; bi = q;
    }
    const k = tile[bi]; out[i] = k; pl[i] = c.plate[bi]; got[i] = k; uses[k]++;
  }
  return { tile: out, plate: pl };
}
