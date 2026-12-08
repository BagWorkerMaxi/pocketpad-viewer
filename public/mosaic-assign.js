// Photo mosaic, "All 2,500": every Pocket goes in exactly one cell, and every tile gets its own backdrop colour.
// A tile's average colour = coverage * sprite colour + (1 - coverage) * backdrop, so for each (cell, Pocket) the backdrop that
// makes the tile average equal the picture's colour is solved directly (clamped to what a screen can show).
//  1) cost[i*n+k]: leftover colour error + how far the backdrop must stray + a penalty if the sprite would vanish into it
//  2) auction algorithm (one-to-one, near-optimal), then a swap polish
//  3) dispersal: swaps that break up runs of look-alike sprites (all those seeds) while the colour cost stays low
// Pure functions: used by the worker and as the main-thread fallback.

const BETA = 0.10, GAMMA = 0.6, VIS = 46;   // backdrop-stray weight, vanishing-sprite weight, min sprite/backdrop distance
export const cfg = { MU: 380, tries: 900000, T0: 0 };   // how much look-alike neighbours cost (in colour-cost units)

export function prep(meta) {
  const n = meta.cov.length, c = new Float32Array(n), cF = new Float32Array(n * 3), F = new Float32Array(n * 3), inv = new Float32Array(n), feat = new Float32Array(n * 5);
  for (let k = 0; k < n; k++) {
    const cv = Math.min(meta.cov[k] / 255, 0.97); c[k] = cv; inv[k] = 1 / (1 - cv);
    for (let ch = 0; ch < 3; ch++) { F[k * 3 + ch] = meta.rgb[k * 3 + ch]; cF[k * 3 + ch] = cv * meta.rgb[k * 3 + ch]; feat[k * 5 + ch] = meta.rgb[k * 3 + ch]; }
    feat[k * 5 + 3] = cv * 120; feat[k * 5 + 4] = (meta.stage ? meta.stage[k] : 0) * 70;
  }
  // how alike two Pockets look (0..255), used to keep look-alikes apart
  const sim = new Uint8Array(n * n), s2 = 1 / (2 * 42 * 42);
  for (let a = 0; a < n; a++) for (let b = a; b < n; b++) {
    let d = 0; for (let q = 0; q < 5; q++) { const x = feat[a * 5 + q] - feat[b * 5 + q]; d += x * x; }
    const v = Math.round(255 * Math.exp(-d * s2)); sim[a * n + b] = v; sim[b * n + a] = v;
  }
  return { n, c, cF, F, inv, sim };
}

const rm = (dr, dg, db, r) => (2 + r / 256) * dr * dr + 4 * dg * dg + (2 + (255 - r) / 256) * db * db;

export function costMatrix(P, tgt, w, cells) {
  const { n, c, cF, F, inv } = P, cost = new Float32Array(cells * n);
  for (let i = 0; i < cells; i++) {
    const tr = tgt[i * 3], tg = tgt[i * 3 + 1], tb = tgt[i * 3 + 2], wi = w[i], o = i * n;
    for (let k = 0; k < n; k++) {
      const k3 = k * 3, iv = inv[k];
      let br = (tr - cF[k3]) * iv, bg = (tg - cF[k3 + 1]) * iv, bb = (tb - cF[k3 + 2]) * iv;
      br = br < 0 ? 0 : br > 255 ? 255 : br; bg = bg < 0 ? 0 : bg > 255 ? 255 : bg; bb = bb < 0 ? 0 : bb > 255 ? 255 : bb;
      const ck = 1 - c[k], mr = cF[k3] + ck * br, mg = cF[k3 + 1] + ck * bg, mb = cF[k3 + 2] + ck * bb;
      const res = rm(tr - mr, tg - mg, tb - mb, (tr + mr) / 2);
      const dev = rm(tr - br, tg - bg, tb - bb, (tr + br) / 2);
      const vis = Math.sqrt(rm(F[k3] - br, F[k3 + 1] - bg, F[k3 + 2] - bb, (F[k3] + br) / 2)), vp = vis < VIS ? (VIS - vis) : 0;
      cost[o + k] = (res * 0.04 + dev * BETA * 0.02 + vp * vp * GAMMA) * wi + ((i * 2654435761 + k * 40503) >>> 7 & 255) * 0.004;
    }
  }
  return cost;
}

export function auction(cost, n, epsEnd = 0.5) {
  let maxC = 0; for (let i = 0; i < cost.length; i++) if (cost[i] > maxC) maxC = cost[i];
  const price = new Float64Array(n), owner = new Int32Array(n), objOwner = new Int32Array(n), queue = new Int32Array(n);
  let eps = Math.max(maxC / 4, epsEnd), iters = 0;
  for (;;) {
    owner.fill(-1); objOwner.fill(-1); let qn = n; for (let i = 0; i < n; i++) queue[i] = i;
    while (qn > 0) {
      const i = queue[--qn], o = i * n; let best = -1e300, second = -1e300, bj = 0;
      for (let k = 0; k < n; k++) { const v = -cost[o + k] - price[k]; if (v > best) { second = best; best = v; bj = k; } else if (v > second) second = v; }
      price[bj] += best - second + eps; iters++;
      const prev = objOwner[bj]; objOwner[bj] = i; owner[i] = bj;
      if (prev >= 0) { owner[prev] = -1; queue[qn++] = prev; }
    }
    if (eps <= epsEnd) break;
    eps = Math.max(eps / 5, epsEnd);
  }
  return { owner, iters };
}

// Swap Pockets between cells when that lowers: colour cost + MU * (look-alike neighbours). Local swaps mostly, a few far ones.
export function disperse(P, cost, owner, cols, rows, tries = cfg.tries, seed = 7) {
  const n = cols * rows, sim = P.sim, N = P.n; let s = seed >>> 0;
  const rnd = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
  const nbr = (i) => { const r = (i / cols) | 0, c = i - r * cols; return [r, c]; };
  const local = (i, k) => {
    const r = (i / cols) | 0, c = i - r * cols; let e = cost[i * N + k], t = 0;
    for (let dr = -1; dr <= 1; dr++) { const rr = r + dr; if (rr < 0 || rr >= rows) continue; for (let dc = -1; dc <= 1; dc++) { if (!dr && !dc) continue; const cc = c + dc; if (cc < 0 || cc >= cols) continue; t += (dr && dc ? 0.6 : 1) * sim[k * N + owner[rr * cols + cc]]; } }
    return e + cfg.MU * t / 255;
  };
  let acc = 0;
  for (let it = 0; it < tries; it++) {
    const i = (rnd() * n) | 0; let j;
    if (rnd() < 0.8) { const r = (i / cols) | 0, c = i - r * cols, rr = r + ((rnd() * 17) | 0) - 8, cc = c + ((rnd() * 17) | 0) - 8; if (rr < 0 || cc < 0 || rr >= rows || cc >= cols) continue; j = rr * cols + cc; } else j = (rnd() * n) | 0;
    if (i === j) continue;
    const ki = owner[i], kj = owner[j], before = local(i, ki) + local(j, kj);
    owner[i] = kj; owner[j] = ki; const after = local(i, kj) + local(j, ki);
    const dlt = after - before, T = cfg.T0 * (1 - it / tries);
    if (dlt < -1e-6 || (T > 1e-3 && rnd() < Math.exp(-dlt / T))) acc++; else { owner[i] = ki; owner[j] = kj; }
  }
  return acc;
}

// Final backdrop colour of each tile and how much of the picture's colour to lay back over it (tone match).
export function finish(P, tgt, owner, n) {
  const bg = new Uint8Array(n * 3), tone = new Uint8Array(n), { c, cF, inv } = P;
  for (let i = 0; i < n; i++) {
    const k = owner[i]; let m = [0, 0, 0];
    for (let ch = 0; ch < 3; ch++) { let b = (tgt[i * 3 + ch] - cF[k * 3 + ch]) * inv[k]; b = b < 0 ? 0 : b > 255 ? 255 : b; bg[i * 3 + ch] = Math.round(b); m[ch] = cF[k * 3 + ch] + (1 - c[k]) * b; }
    const d = Math.sqrt(rm(tgt[i * 3] - m[0], tgt[i * 3 + 1] - m[1], tgt[i * 3 + 2] - m[2], (tgt[i * 3] + m[0]) / 2));
    tone[i] = Math.round(Math.min(1, d / 70) * 255);   // 0..255 = how far the tile average is from the picture
  }
  return { bg, tone };
}

export function assignAll(P, tgt, w, cols, rows) {
  const n = cols * rows, now = () => (typeof performance !== 'undefined' ? performance.now() : 0), t0 = now(), t = {};
  const cost = costMatrix(P, tgt, w, n); t.cost = Math.round(now() - t0);
  const a = auction(cost, n, 1.0); t.auction = Math.round(now() - t0);
  disperse(P, cost, a.owner, cols, rows); t.disperse = Math.round(now() - t0);
  const f = finish(P, tgt, a.owner, n), tile = new Uint16Array(n); for (let i = 0; i < n; i++) tile[i] = a.owner[i];
  return { tile, bg: f.bg, tone: f.tone, ms: Math.round(now() - t0), t };
}
