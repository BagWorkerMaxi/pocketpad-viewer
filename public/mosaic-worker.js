import { prep, assignAll } from './mosaic-assign.js?v=20261208mo3';
let meta = null, P = null;
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') { meta = m.meta; return; }
  if (m.type === 'match') {
    if (!P) P = prep(meta);
    const r = assignAll(P, m.tgt, m.w, m.cols, m.rows);
    self.postMessage({ type: 'done', id: m.id, tile: r.tile, bg: r.bg, tone: r.tone, ms: r.ms, t: r.t }, [r.tile.buffer, r.bg.buffer, r.tone.buffer]);
  }
};
