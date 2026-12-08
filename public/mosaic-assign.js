// Photo mosaic, "All 2,500" mode: every Pocket goes in exactly one cell. Pure functions (worker + fallback).
// 1) cost[i*n+k] = best-backdrop colour error of putting Pocket k in cell i (weighted by how much the cell matters)
// 2) a near-optimal one-to-one assignment: auction algorithm with epsilon scaling, then pairwise-swap polish
import { rgb2lab } from './mosaic-match.js?v=20261208mo2';
const WL = 1.0, WC = 0.9;

// Lab colour of every (Pocket, backdrop) tile, as the canvas will show it.
export function tileLabs(meta, plates) {
  const n = meta.cov.length, P = plates.length, L = new Float32Array(n * P), A = new Float32Array(n * P), B = new Float32Array(n * P), t = [0, 0, 0];
  for (let k = 0; k < n; k++) {
    const cv = meta.cov[k] / 255, r = meta.rgb[k * 3], g = meta.rgb[k * 3 + 1], b = meta.rgb[k * 3 + 2];
    for (let p = 0; p < P; p++) { rgb2lab(cv * r + (1 - cv) * plates[p][0], cv * g + (1 - cv) * plates[p][1], cv * b + (1 - cv) * plates[p][2], t); const q = k * P + p; L[q] = t[0]; A[q] = t[1]; B[q] = t[2]; }
  }
  return { n, P, L, A, B };
}

export function costMatrix(tl, lab, w, cells) {
  const { n, P, L, A, B } = tl, cost = new Float32Array(cells * n), plate = new Uint8Array(cells * n);
  for (let i = 0; i < cells; i++) {
    const tl0 = lab[i * 3], ta = lab[i * 3 + 1], tb = lab[i * 3 + 2], wi = w[i], o = i * n;
    for (let k = 0; k < n; k++) {
      let best = 1e30, bp = 0, q = k * P;
      for (let p = 0; p < P; p++, q++) { const dl = L[q] - tl0, da = A[q] - ta, db = B[q] - tb, d = WL * dl * dl + WC * (da * da + db * db); if (d < best) { best = d; bp = p; } }
      cost[o + k] = best * wi; plate[o + k] = bp;
    }
  }
  return { cost, plate };
}

// Forward auction (people = cells, objects = Pockets), minimising total cost. Returns cellOf[k]... as owner[i] = k.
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

// Swap two cells' Pockets whenever that lowers the total. Converges fast from a good start.
export function polish(cost, owner, n, passes = 12) {
  let swaps = 0;
  for (let pass = 0; pass < passes; pass++) {
    let changed = 0;
    for (let i = 0; i < n; i++) {
      const oi = i * n; let ki = owner[i];
      for (let j = i + 1; j < n; j++) {
        const kj = owner[j], oj = j * n;
        if (cost[oi + kj] + cost[oj + ki] < cost[oi + ki] + cost[oj + kj] - 1e-6) { owner[i] = kj; owner[j] = ki; ki = kj; changed++; }
      }
    }
    swaps += changed; if (!changed) break;
  }
  return swaps;
}

export function total(cost, owner, n) { let s = 0; for (let i = 0; i < n; i++) s += cost[i * n + owner[i]]; return s; }

// The whole job: cost matrix, auction, polish. Returns tile[i] = Pocket index, plate[i] = backdrop index.
export function assignAll(tl, lab, w, n) {
  const t0 = typeof performance !== 'undefined' ? performance.now() : 0, cm = costMatrix(tl, lab, w, n), a = auction(cm.cost, n); polish(cm.cost, a.owner, n);
  const tile = new Uint16Array(n), plate = new Uint8Array(n);
  for (let i = 0; i < n; i++) { tile[i] = a.owner[i]; plate[i] = cm.plate[i * n + a.owner[i]]; }
  return { tile, plate, ms: Math.round((typeof performance !== 'undefined' ? performance.now() : 0) - t0) };
}
