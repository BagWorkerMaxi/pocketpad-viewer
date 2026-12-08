// Growth timeline data. Reads the Pocket contract's own event log from the public chain RPC and writes
// static JSON shards (public/data/timeline/*.json) so the site stays static. Nothing is estimated:
// every date is either inside the event itself (Sprouted, Watered, Died) or the timestamp of the block
// the event landed in (Mint, Transfer). Events that carry no date are never shown with one.
import { mkdirSync, writeFileSync, readdirSync, rmSync } from 'node:fs';
import { CONTRACT, RPC, SUPPLY, getJSON } from '../lib/pp.js';

const FROM_BLOCK = 108_000_000; // the contract's first event is at block 108,206,645
const SHARD = 250;
const T = {
  transfer: '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef',
  sprouted: '0xe29ebc67f7ab4e54286f0294a5468b83aa041b047db4879033e592d1efbd8087',
  watered: '0xb96217ed9df8607595bc62d767a599c8566c7e99736aaae4c89968b8bdf50f84',
  lapsed: '0x8f8282f39bf26452289f46f20141ddf35fd79c93b403012655d8d4de6aeaf189',
  died: '0xb7e7ad112c486779df08061dedbe4fb893c8149dbf295f62d31596e2ccf1fbd0',
  reset: '0x7ea83dd78ed9666cfce3bd3c58705c5a7a98983bc1223fbd493d4e1c011f4d8d',
  pub: '0xe72889c24404103f8d4fb5b88d4aa089d74047ae6be1275b9d5983893942d7aa',
  res: '0xe9f106e5e2e6e72e6870b6dbc5b46e4d847455eff1d1b1e33a900ab145e37f6a',
  allow: '0xcf9304dd7571b0cb9b18add0a80728897ca5dbd442e59ab8f6d568baff0de4fb',
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rpc = (body) => getJSON(RPC, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }, 8);
const hex = (n) => '0x' + n.toString(16);
const words = (d) => { const s = d.slice(2), o = []; for (let i = 0; i < s.length; i += 64) o.push(BigInt('0x' + s.slice(i, i + 64))); return o; };
const addr = (t) => '0x' + t.slice(-40);

const t0 = Date.now();
const head = parseInt((await rpc({ jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] })).result, 16);
const logs = [];
async function scan(a, b) {
  const j = await rpc({ jsonrpc: '2.0', id: 1, method: 'eth_getLogs', params: [{ address: CONTRACT, fromBlock: hex(a), toBlock: hex(b), topics: [Object.values(T)] }] });
  if (j.error) { if (a === b) throw new Error('one block holds too many logs'); const m = Math.floor((a + b) / 2); await scan(a, m); await scan(m + 1, b); return; }
  logs.push(...j.result);
}
for (let from = FROM_BLOCK; from <= head; from += 9_000_000) { await scan(from, Math.min(head, from + 8_999_999)); await sleep(150); }
console.log('logs', logs.length, 'head', head, ((Date.now() - t0) / 1000).toFixed(0) + 's');

// Chain order, then group per Pocket.
const ord = (l) => parseInt(l.blockNumber, 16) * 1e6 + parseInt(l.logIndex, 16);
logs.sort((a, b) => ord(a) - ord(b));
const idOf = (l) => Number(BigInt(l.topics[l.topics[0] === T.transfer ? 3 : 1]));
const per = new Map();
for (const l of logs) { const id = idOf(l); if (id < 1 || id > SUPPLY) continue; if (!per.has(id)) per.set(id, []); per.get(id).push(l); }

// Timestamps only for the blocks of mints and transfers (the only events that carry none).
const need = new Set();
for (const l of logs) if (l.topics[0] === T.transfer) need.add(parseInt(l.blockNumber, 16));
const blocks = [...need]; const bts = new Map();
const chunks = []; for (let i = 0; i < blocks.length; i += 100) chunks.push(blocks.slice(i, i + 100));
let done = 0;
for (const c of chunks) {
  const j = await rpc(c.map((n) => ({ jsonrpc: '2.0', id: n, method: 'eth_getBlockByNumber', params: [hex(n), false] })));
  for (const x of j) if (x.result) bts.set(x.id, parseInt(x.result.timestamp, 16));
  if (++done % 20 === 0) console.log('blocks', done * 100, '/', blocks.length);
  await sleep(200);
}
const missing = blocks.filter((n) => !bts.has(n)); if (missing.length) throw new Error('missing block timestamps: ' + missing.length);
const headTs = parseInt((await rpc({ jsonrpc: '2.0', id: 1, method: 'eth_getBlockByNumber', params: [hex(head), false] })).result.timestamp, 16);

// Per Pocket: mint, hand-overs, sprouting, a watering summary per stretch (so 25,000 waterings stay a handful of rows), death.
const out = {}; let nEv = 0;
for (const [id, ls] of per) {
  const ev = []; let w = null;
  const flush = () => { if (w) { ev.push(['w', w.first, w.last, w.n, w.days, w.streak, w.lapses]); w = null; } };
  const mintSrc = new Map();
  for (const l of ls) { const k = l.topics[0]; if (k === T.pub || k === T.res || k === T.allow) mintSrc.set(l.transactionHash, k === T.pub ? 'p' : k === T.res ? 'r' : 'a'); }
  const resets = new Set(ls.filter((l) => l.topics[0] === T.reset).map((l) => l.transactionHash));
  for (const l of ls) {
    const k = l.topics[0], bn = parseInt(l.blockNumber, 16), d = words(l.data);
    if (k === T.transfer) {
      flush();
      const from = addr(l.topics[1]), to = addr(l.topics[2]);
      if (/^0x0{40}$/.test(from)) ev.push(['m', bts.get(bn), to, l.transactionHash, mintSrc.get(l.transactionHash) || '']);
      else ev.push(['t', bts.get(bn), from, to, l.transactionHash, resets.has(l.transactionHash) ? 1 : 0]);
    } else if (k === T.sprouted) { flush(); ev.push(['s', Number(d[0])]); w = { first: null, last: null, n: 0, days: 0, streak: 0, lapses: 0 }; }
    else if (k === T.watered) {
      if (!w) { w = { first: null, last: null, n: 0, days: 0, streak: 0, lapses: 0 }; }
      const at = Number(d[0]); if (w.first == null) w.first = at; w.last = at; w.n++; w.days = Math.max(w.days, Number(d[1])); w.streak = Math.max(w.streak, Number(d[2]));
    } else if (k === T.lapsed) { if (w) w.lapses++; }
    else if (k === T.died) { flush(); ev.push(['d', Number(d[2]), Number(d[0]), Number(d[1])]); }
  }
  flush();
  out[id] = ev;
  nEv += out[id].length;
}

const dir = new URL('../public/data/timeline/', import.meta.url);
mkdirSync(dir, { recursive: true });
for (const f of readdirSync(dir)) if (f.endsWith('.json')) rmSync(new URL(f, dir));
for (let s = 0; s * SHARD < SUPPLY; s++) {
  const o = {}; for (let id = s * SHARD + 1; id <= Math.min(SUPPLY, (s + 1) * SHARD); id++) o[id] = out[id] || [];
  writeFileSync(new URL(`${s}.json`, dir), JSON.stringify(o));
}
writeFileSync(new URL('index.json', dir), JSON.stringify({ generatedAt: new Date().toISOString(), head, headAt: headTs, shard: SHARD, pockets: per.size, events: nEv }));
console.log('timeline', per.size, 'pockets', nEv, 'events', ((Date.now() - t0) / 1000).toFixed(0) + 's');
