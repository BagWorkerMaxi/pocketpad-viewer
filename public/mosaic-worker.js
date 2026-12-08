import { buildCandidates, matchCells, plateSet } from './mosaic-match.js?v=20261208mo1';
let meta = null; const cache = new Map();
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') { meta = m.meta; return; }
  if (m.type === 'match') {
    let c = cache.get(m.mode); if (!c) { c = buildCandidates(meta, plateSet(m.mode)); cache.set(m.mode, c); }
    const r = matchCells(c, m.lab, m.cols, m.rows, m.variety);
    self.postMessage({ type: 'done', id: m.id, tile: r.tile, plate: r.plate }, [r.tile.buffer, r.plate.buffer]);
  }
};
