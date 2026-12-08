import { plateSet } from './mosaic-match.js?v=20261208mo2';
import { tileLabs, assignAll } from './mosaic-assign.js?v=20261208mo2';
let meta = null, tl = null, plates = null;
self.onmessage = (e) => {
  const m = e.data;
  if (m.type === 'init') { meta = m.meta; return; }
  if (m.type === 'match') {
    if (!tl) { plates = plateSet(); tl = tileLabs(meta, plates); }
    const r = assignAll(tl, m.lab, m.w, m.n);
    self.postMessage({ type: 'done', id: m.id, tile: r.tile, plate: r.plate, ms: r.ms }, [r.tile.buffer, r.plate.buffer]);
  }
};
