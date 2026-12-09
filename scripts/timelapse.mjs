// Garden Timelapse data: every Pocket's dated stage changes, read from public chain logs (free, no key).
// Writes public/data/timelapse.json. Incremental: re-reads only blocks after the last run's lastBlock.
// Never fails the refresh: on any error it keeps the previous file and exits 0.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { CONTRACT, RPC, SUPPLY } from '../lib/pp.js';

const OUT = new URL('../public/data/timelapse.json', import.meta.url);
const WOUT = new URL('./timelapse-water.json', import.meta.url); // every watering: [time, wateredDays, streak] per plant period (feeds timelapse-art.py, not shipped)
const RAW = new URL('../data/raw.json', import.meta.url);
const FROM = 108200000; // a little before the contract's first log (block 108206645)
const T = {
  xfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef', // Transfer (mint = from 0x0)
  plant: '0xe29ebc67f7ab4e54286f0294a5468b83aa041b047db4879033e592d1efbd8087', // planted (id; data: ts)
  reset: '0x7ea83dd78ed9666cfce3bd3c58705c5a7a98983bc1223fbd493d4e1c011f4d8d', // reset on transfer (id, from, to)
  water: '0xb96217ed9df8607595bc62d767a599c8566c7e99736aaae4c89968b8bdf50f84', // watered (id; data: ts, wateredDays, streak)
  spirit: '0xb7e7ad112c486779df08061dedbe4fb893c8149dbf295f62d31596e2ccf1fbd0', // died + revealed (id; data: ordinal, rank, diedTs)
};
const K = { plant: 1, reset: 2, spirit: 3 };
const ZERO = '0x' + '0'.repeat(64);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hx = (n) => '0x' + n.toString(16);

async function call(body) {
  for (let i = 0; i < 12; i++) {
    try {
      const r = await fetch(RPC, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': 'pocket-viewer-timelapse (unofficial fan viewer)' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) });
      const j = await r.json().catch(() => null);
      if (r.status === 429 || !j) { await sleep(1500 + 500 * i); continue; }
      if (Array.isArray(body)) { if (Array.isArray(j) && j.every((x) => x.result)) return j; await sleep(1500 + 500 * i); continue; }
      if (j.error) { if (/exceeds limit|too many|range/i.test(j.error.message)) { const e = new Error('LIMIT'); e.limit = true; throw e; } await sleep(1000 * (i + 1)); continue; }
      return j.result;
    } catch (e) { if (e.limit) throw e; await sleep(1000 * (i + 1)); }
  }
  throw new Error('RPC kept failing');
}
const rpc = (method, params) => call({ jsonrpc: '2.0', id: 1, method, params });

async function logs(topics, a, b, out) {
  try { out.push(...await rpc('eth_getLogs', [{ address: CONTRACT, topics, fromBlock: hx(a), toBlock: hx(b) }])); }
  catch (e) { if (!e.limit || a >= b) throw e; const m = Math.floor((a + b) / 2); await logs(topics, a, m, out); await logs(topics, m + 1, b, out); }
}
async function blockTimes(blocks, cache) {
  const need = [...new Set(blocks)].filter((b) => cache[b] == null);
  for (let i = 0; i < need.length; i += 50) {
    const chunk = need.slice(i, i + 50);
    const j = await call(chunk.map((b, k) => ({ jsonrpc: '2.0', id: k, method: 'eth_getBlockByNumber', params: [hx(b), false] })));
    for (const x of j) cache[chunk[x.id]] = parseInt(x.result.timestamp, 16);
    await sleep(300);
  }
}

async function main() {
  const t0run = Date.now();
  let prev = null, prevW = null;
  if (existsSync(OUT) && existsSync(WOUT) && !process.argv.includes('--full')) {
    try { prev = JSON.parse(readFileSync(OUT, 'utf8')); prevW = JSON.parse(readFileSync(WOUT, 'utf8')); if (prev.v !== 3 || !Array.isArray(prev.tok) || prevW.lastBlock !== prev.lastBlock || !Array.isArray(prevW.w)) { prev = null; prevW = null; } } catch { prev = null; prevW = null; }
  }
  const head = parseInt(await rpc('eth_blockNumber', []), 16);
  const from = prev ? prev.lastBlock + 1 : FROM;
  if (from > head) { console.log('timelapse: up to date'); return; }
  const raw = [];
  for (let a = from; a <= head; a += 20000000) await logs([[T.plant, T.reset, T.spirit, T.water]], a, Math.min(head, a + 19999999), raw);
  const mints = [];
  if (!prev) for (let a = from; a <= head; a += 20000000) await logs([T.xfer, ZERO], a, Math.min(head, a + 19999999), mints);
  const ev = [...mints.map((l) => ({ k: 'mint', id: parseInt(l.topics[3], 16), l })), ...raw.map((l) => ({ k: l.topics[0] === T.plant ? 'plant' : l.topics[0] === T.reset ? 'reset' : l.topics[0] === T.water ? 'water' : 'spirit', id: parseInt(l.topics[1], 16), l }))]
    .map((e) => ({ ...e, b: parseInt(e.l.blockNumber, 16), i: parseInt(e.l.logIndex, 16) }))
    .sort((x, y) => x.b - y.b || x.i - y.i);

  // per-token state, continuing from the previous file when incremental
  const t0 = prev ? prev.t0 : null;
  const tok = prev ? prev.tok.map((a) => a.slice()) : Array.from({ length: SUPPLY }, () => null);
  const state = tok.map((a) => { if (!a) return null; const last = a.length > 1 ? a[a.length - 2] : 0; return last === K.plant ? 'plant' : last === K.spirit ? 'spirit' : 'seed'; });
  const pw = prevW ? prevW.w.map((p) => p.map((a) => a.slice())) : Array.from({ length: SUPPLY }, () => []); // per token, per plant period: flat [t, wateredDays, streak, ...] for every watering
  const keep = []; // events that change the shown stage
  for (const e of ev) {
    const j = e.id - 1; if (j < 0 || j >= SUPPLY) continue;
    if (e.k === 'mint') { if (state[j] == null) { state[j] = 'seed'; keep.push(e); } }
    else if (e.k === 'plant' && state[j] === 'seed') { state[j] = 'plant'; e.ts = Number(BigInt(e.l.data.slice(0, 66))); keep.push(e); pw[j].push([]); }
    else if (e.k === 'water' && state[j] === 'plant') {
      const f = e.l.data.slice(2).match(/.{64}/g).map((x) => Number(BigInt('0x' + x))), a = pw[j][pw[j].length - 1], n = a.length;
      if (!(n && a[n - 3] === f[0] && a[n - 2] === f[1] && a[n - 1] === f[2] || (n && a[n - 3].a === f[0] && a[n - 2] === f[1] && a[n - 1] === f[2]))) a.push({ a: f[0] }, f[1], f[2]); // the same transaction logs twice
    }
    else if (e.k === 'reset' && state[j] === 'plant') { state[j] = 'seed'; keep.push(e); }
    else if (e.k === 'spirit' && state[j] !== 'spirit') { state[j] = 'spirit'; keep.push(e); }
  }
  const cache = {};
  await blockTimes([head, ...keep.filter((e) => e.ts == null).map((e) => e.b)], cache);
  const base = t0 ?? Math.min(...keep.filter((e) => e.k === 'mint').map((e) => cache[e.b]));
  for (const e of keep) {
    const t = (e.ts ?? cache[e.b]) - base, j = e.id - 1;
    if (e.k === 'mint') tok[j] = [t];
    else if (tok[j]) tok[j].push(K[e.k], t);
  }
  const missing = tok.filter((a) => !a).length;
  if (missing) throw new Error(missing + ' Pockets have no mint');
  for (const per of pw) for (const a of per) for (let q = 0; q < a.length; q += 3) if (typeof a[q] === 'object') a[q] = a[q].a - base;
  const out = { v: 3, generatedAt: new Date().toISOString(), lastBlock: head, t0: base, t1: cache[head], kinds: { 1: 'plant', 2: 'reset', 3: 'spirit' }, tok };
  // sanity check against today's snapshot when it is there (warn only)
  if (existsSync(RAW)) {
    try {
      const snap = JSON.parse(readFileSync(RAW, 'utf8'));
      let bad = 0;
      for (const p of snap.pockets) { const cur = p.spirit || p.dead ? 'spirit' : p.seed ? 'seed' : 'plant'; if (state[p.id - 1] !== cur) bad++; }
      console.log('timelapse: stage check vs snapshot,', bad, 'mismatches');
    } catch {}
  }
  writeFileSync(OUT, JSON.stringify(out));
  writeFileSync(WOUT, JSON.stringify({ v: 3, lastBlock: head, t0: base, w: pw }));
  const c = { seed: 0, plant: 0, spirit: 0 }; for (const s of state) c[s]++;
  console.log('timelapse:', prev ? 'incremental' : 'full', 'blocks', from, '->', head, '| new events', keep.length, '| now', c, '|', ((Date.now() - t0run) / 1000).toFixed(0) + 's');
}
main().catch((e) => { console.log('timelapse: skipped, kept previous file:', e.message); process.exit(0); });
