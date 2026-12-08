// Pocket Mosaic: rebuild any picture out of the 2,500 real Pocket sprites, matched by colour.
// 100% in the browser. The picture is never uploaded. Free: canvas, a worker and MediaRecorder only.
import { T, rgb2lab, lab2rgb, plateSet } from './mosaic-match.js?v=20261208mo2';
import { tileLabs, assignAll } from './mosaic-assign.js?v=20261208mo2';

const V = '20261208mo2';
const N = 2500; // every Pocket, once
const $ = (s, el = document) => el.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const BG = '#150d08';

let root = null, token = 0;
let meta = null, atlas = null, loading = null, worker = null, workerBad = false, jobId = 0, pending = null, busy = false, fbTl = null;
let img = null, imgName = 'photo'; // decoded source picture
let opt = { shape: 'square', tint: 20, focus: 50, focusAuto: true };
let R = null;            // current result {cols, rows, tile, plate, rgb, plates, plateStyle, cellStyle, overview}
let view = { z: 1, ox: 0, oy: 0, w: 0, h: 0, dpr: 1, fit: 1 };
let dirty = false, raf = 0, hoverCell = -1, focusCell = null, ro = null, recording = false, lastVideoUrl = null;

const ICON_UP = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path d="M12 16V5m0 0-4 4m4-4 4 4M5 19h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// ------------------------------------------------------------------------------------------------ loading (only on this route)
function loadAssets() {
  if (loading) return loading;
  loading = (async () => {
    const [m, im] = await Promise.all([
      fetch('/mosaic/tiles.json').then((r) => { if (!r.ok) throw new Error('tiles'); return r.json(); }),
      new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('atlas')); i.src = '/mosaic/tiles.webp'; }),
    ]);
    meta = m; atlas = im;
    try { worker = new Worker('/mosaic-worker.js?v=' + V, { type: 'module' }); worker.postMessage({ type: 'init', meta: { cov: m.cov, rgb: m.rgb } }); worker.onmessage = onWorker; worker.onerror = () => { workerBad = true; worker = null; if (pending) { const p = pending; pending = null; busy = false; runMatch(p); } }; }
    catch { workerBad = true; worker = null; }
  })();
  loading.catch(() => { loading = null; });
  return loading;
}

// ------------------------------------------------------------------------------------------------ page shell
function paintShell() {
  root.innerHTML = `
  <div class="ms-shell">
    <div class="ms-drop" id="msDrop" tabindex="0" role="button" aria-label="Choose a picture">
      <input type="file" accept="image/*" id="msFile" hidden>
      <div class="ms-drop-in">
        <span class="ms-drop-ic">${ICON_UP}</span>
        <b>Drop a picture here</b>
        <span>or tap to choose one. A profile picture works best. It never leaves your device.</span>
        <span class="ms-err" id="msErr" role="alert"></span>
      </div>
    </div>
    <div class="ms-stage" id="msStage" hidden>
      <div class="ms-view-col">
        <div class="ms-view-wrap" id="msWrap">
          <canvas class="ms-view" id="msView" aria-label="Your picture rebuilt from Pockets. Scroll or pinch to zoom, drag to move."></canvas>
          <div class="ms-chip" id="msChip" hidden></div>
          <div class="ms-zoom" role="group" aria-label="Zoom">
            <button type="button" data-z="in" aria-label="Zoom in">+</button>
            <button type="button" data-z="out" aria-label="Zoom out">−</button>
            <button type="button" data-z="fit" aria-label="Fit to view">Fit</button>
          </div>
          <div class="ms-busy" id="msBusy" hidden><span></span></div>
        </div>
        <p class="ms-count" id="msCount">2,500 Pockets · each used once</p>
        <p class="ms-hint" id="msHint">Scroll or pinch to zoom in until every dot is a Pocket. Drag to move around.</p>
      </div>
      <aside class="ms-panel" aria-label="Mosaic controls">
        <div class="ms-ctl"><span class="ms-lab">Shape</span>
          <div class="ms-seg" data-k="shape">
            <button type="button" data-v="square" aria-pressed="true">Square</button>
            <button type="button" data-v="header" aria-pressed="false">X header</button>
            <button type="button" data-v="original" aria-pressed="false">Original</button>
          </div></div>
        <div class="ms-ctl ms-focus" id="msFocusRow" hidden><span class="ms-lab">Focus <output id="msFocusOut"></output></span>
          <input type="range" id="msFocus" min="0" max="100" value="50" aria-label="Which part of the picture to keep"></div>
        <div class="ms-ctl"><span class="ms-lab">Colour tint <output id="msTintOut">20%</output></span>
          <input type="range" id="msTint" min="0" max="30" step="1" value="20" aria-label="Colour tint, zero to thirty percent"></div>
        <div class="ms-actions">
          <div class="ms-row"><select id="msSize" aria-label="Download size"></select><button type="button" class="ms-btn" id="msPng">Download PNG</button></div>
          <div class="ms-row"><button type="button" class="ms-btn ghost" id="msVideo">Zoom video</button><select id="msDir" aria-label="Zoom direction"><option value="out">Zoom out</option><option value="in">Zoom in</option></select></div>
          <div class="ms-row"><button type="button" class="ms-btn ghost" id="msShare" hidden>Share</button><button type="button" class="ms-btn ghost" id="msNew">New picture</button></div>
          <div class="ms-vid" id="msVid" hidden></div>
        </div>
        <p class="ms-foot">Every tile is a real Pocket. Matched on your device, nothing uploaded.</p>
      </aside>
    </div>
    <p class="ms-foot ms-foot-bot">A free Almanac tool. Unofficial, not affiliated with Pocket Pad. <a href="#/soil">Back to the almanac</a></p>
  </div>`;
  const drop = $('#msDrop'), file = $('#msFile');
  drop.addEventListener('click', () => file.click());
  drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } });
  file.addEventListener('change', () => { if (file.files[0]) takeFile(file.files[0]); file.value = ''; });
  ['dragenter', 'dragover'].forEach((t) => document.addEventListener(t, onDrag));
  document.addEventListener('drop', onDrop); document.addEventListener('paste', onPaste);
  $('#msNew').addEventListener('click', () => file.click());
  root.querySelectorAll('.ms-seg').forEach((seg) => seg.addEventListener('click', (e) => {
    const b = e.target.closest('button[data-v]'); if (!b) return;
    seg.querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    opt[seg.dataset.k] = b.dataset.v; setSizes();
    rebuild();
  }));
  const rng = (id, key, out, fmt) => { const el = $(id); el.addEventListener('input', () => { opt[key] = Number(el.value); out(); if (key === 'tint') { if (R) { R.tint = opt.tint / 100; markOverview(); dirty = true; schedule(); } } else rebuildSoon(); }); };
  rng('#msTint', 'tint', syncOut); rng('#msFocus', 'focus', () => { opt.focusAuto = false; syncOut(); });
  $('#msPng').addEventListener('click', downloadPng);
  $('#msVideo').addEventListener('click', makeVideo);
  const sh = $('#msShare'); if (navigator.canShare && navigator.share) { sh.hidden = false; sh.addEventListener('click', sharePng); }
  const z = root.querySelector('.ms-zoom'); z.addEventListener('click', (e) => { const b = e.target.closest('button[data-z]'); if (!b) return; if (b.dataset.z === 'fit') zoomTo(1, view.w / 2, view.h / 2, true); else zoomBy(b.dataset.z === 'in' ? 1.8 : 1 / 1.8, view.w / 2, view.h / 2, true); });
  bindView();
  setSizes(); syncRanges();
}
function syncRanges() { $('#msTint').value = opt.tint; $('#msFocus').value = opt.focus; syncOut(); }
function syncOut() {
  $('#msTintOut').textContent = opt.tint + '%';
  const fo = $('#msFocusOut'); if (fo) fo.textContent = img && needsFocus() ? (cropAxis() === 'y' ? (opt.focus < 34 ? 'top' : opt.focus > 66 ? 'bottom' : 'middle') : (opt.focus < 34 ? 'left' : opt.focus > 66 ? 'right' : 'centre')) : '';
}
// Export sizes. The grid is fixed, so a size is just a whole number of pixels per tile.
function sizeList() {
  const { cols, rows } = gridSize(), long = Math.max(cols, rows), mk = (px, label) => { const c = Math.max(2, Math.round(px / long)); return { v: String(px), w: cols * c, h: rows * c, cell: c, label: label || `${cols * c} × ${rows * c}` }; };
  if (opt.shape === 'square') return [mk(400, '400 × 400 · X profile'), mk(1000), mk(2000), mk(4000)];
  if (opt.shape === 'header') return [{ v: 'x1500', w: 1500, h: 500, cell: 15, bars: true, label: '1500 × 500 · X header' }, mk(2000), mk(4000)];
  return [mk(1000), mk(2000), mk(4000)];
}
function setSizes() {
  const sel = $('#msSize'), list = sizeList(), keep = sel.value;
  sel.innerHTML = list.map((o) => `<option value="${o.v}">${o.label}</option>`).join('');
  sel.value = list.some((o) => o.v === keep) ? keep : (opt.shape === 'header' ? '4000' : opt.shape === 'square' ? '2000' : '2000');
}

// ------------------------------------------------------------------------------------------------ picture in
function onDrag(e) { if (!root || !root.isConnected || root.hidden) return; if (e.dataTransfer && [...(e.dataTransfer.types || [])].includes('Files')) { e.preventDefault(); $('#msDrop')?.classList.add('over'); } }
function onDrop(e) { if (!root || root.hidden) return; $('#msDrop')?.classList.remove('over'); const f = e.dataTransfer?.files?.[0]; if (f) { e.preventDefault(); takeFile(f); } }
function onPaste(e) { if (!root || root.hidden) return; const f = [...(e.clipboardData?.files || [])].find((x) => x.type.startsWith('image/')); if (f) takeFile(f); }
async function takeFile(f) {
  const err = $('#msErr'); if (err) err.textContent = '';
  if (!f.type.startsWith('image/') && !/\.(png|jpe?g|webp|gif|bmp|avif|heic)$/i.test(f.name)) { if (err) err.textContent = 'That does not look like a picture. Try a PNG or JPG.'; return; }
  try {
    await loadAssets();
    let bmp;
    try { bmp = await createImageBitmap(f, { imageOrientation: 'from-image' }); } catch { bmp = await createImageBitmap(f); }
    img = bmp; imgName = (f.name || 'photo').replace(/\.[^.]+$/, '').replace(/[^\w-]+/g, '-').slice(0, 40) || 'photo';
    focusCell = null; opt.focusAuto = true;
    $('#msDrop').classList.add('compact'); $('#msDrop .ms-drop-in b').textContent = 'Drop another picture to start over';
    $('#msStage').hidden = false;
    setSizes();
    await rebuild(true);
  } catch (e) {
    if (err) err.textContent = loading ? 'Could not open that picture. Try a PNG or JPG.' : 'Could not load the Pocket tiles. Check your connection and try again.';
  }
}

// ------------------------------------------------------------------------------------------------ geometry + sampling
// Every mosaic is exactly 2,500 cells, so the grid is a factor pair of 2,500: square 50x50, X header 100x25 (4:1),
// Original takes the pair closest to the picture's own shape (25x100, 20x125, 50x50, 100x25, 125x20 ...).
const PAIRS = [[10, 250], [20, 125], [25, 100], [50, 50], [100, 25], [125, 20], [250, 10]];
function gridSize() {
  if (opt.shape === 'square') return { cols: 50, rows: 50 };
  if (opt.shape === 'header') return { cols: 100, rows: 25 };
  const r = img ? img.width / img.height : 1; let best = PAIRS[3], bd = 1e9;
  for (const p of PAIRS) { const d = Math.abs(Math.log(r / (p[0] / p[1]))); if (d < bd) { bd = d; best = p; } }
  return { cols: best[0], rows: best[1] };
}
function shapeRatio() { const g = gridSize(); return g.cols / g.rows; }
function needsFocus() { return !!img && Math.abs(Math.log((img.width / img.height) / shapeRatio())) > 0.02; }
function cropAxis() { if (!img) return 'y'; return img.width / img.height > shapeRatio() ? 'x' : 'y'; }
function cropRect() {
  const ratio = shapeRatio(), ir = img.width / img.height;
  if (ir > ratio) { const w = img.height * ratio, x = (img.width - w) * opt.focus / 100; return { x, y: 0, w, h: img.height }; }
  const h = img.width / ratio, y = (img.height - h) * opt.focus / 100; return { x: 0, y, w: img.width, h };
}
// Where to cut when the shape is narrower than the picture: the band with the most detail, leaning to the middle.
function autoFocusPos() {
  const ratio = shapeRatio(), ir = img.width / img.height, S = 96, wd = ir >= 1 ? S : Math.round(S * ir), ht = ir >= 1 ? Math.round(S / ir) : S;
  const cv = document.createElement('canvas'); cv.width = wd; cv.height = ht; const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.fillStyle = '#1d130d'; cx.fillRect(0, 0, wd, ht); cx.drawImage(img, 0, 0, wd, ht);
  const d = cx.getImageData(0, 0, wd, ht).data, lum = (x, y) => { const p = (y * wd + x) * 4; return d[p] * 0.3 + d[p + 1] * 0.59 + d[p + 2] * 0.11; };
  const horiz = ir > ratio, len = horiz ? wd : ht, win = horiz ? ht * ratio : wd / ratio, e = new Float32Array(len);
  for (let y = 1; y < ht - 1; y++) for (let x = 1; x < wd - 1; x++) e[horiz ? x : y] += Math.hypot(lum(x + 1, y) - lum(x - 1, y), lum(x, y + 1) - lum(x, y - 1));
  let best = 50, bs = -1; const span = len - win;
  for (let f = 0; f <= 100; f += 2) {
    const a = Math.round(span * f / 100), b = Math.round(a + win); let sum = 0; for (let i = a; i < b && i < len; i++) sum += e[i];
    const mid = (a + win / 2) / len, sc = sum * Math.max(0.05, 1 - 1.3 * Math.abs(mid - (horiz ? 0.5 : 0.37))); if (sc > bs) { bs = sc; best = f; }
  }
  return best;
}
// average colour of every grid cell: halve the crop down in steps (no aliasing), then box-average to cols x rows
function sampleCells(cols, rows) {
  const cr = cropRect(); const S = 4;
  let w = Math.min(cols * S * 4, Math.round(cr.w)), h = Math.round(w * cr.h / cr.w);
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h; let cx = cv.getContext('2d', { willReadFrequently: true });
  cx.fillStyle = '#1d130d'; cx.fillRect(0, 0, w, h); cx.imageSmoothingQuality = 'high';
  cx.drawImage(img, cr.x, cr.y, cr.w, cr.h, 0, 0, w, h);
  const tw = cols * S, th = rows * S;
  while (w > tw * 2) { const nw = Math.max(tw, Math.round(w / 2)), nh = Math.max(th, Math.round(h / 2)); const c2 = document.createElement('canvas'); c2.width = nw; c2.height = nh; const x2 = c2.getContext('2d', { willReadFrequently: true }); x2.imageSmoothingQuality = 'high'; x2.drawImage(cv, 0, 0, w, h, 0, 0, nw, nh); cx = x2; w = nw; h = nh; }
  const fin = document.createElement('canvas'); fin.width = tw; fin.height = th; const fx = fin.getContext('2d', { willReadFrequently: true }); fx.imageSmoothingQuality = 'high'; fx.drawImage(cx.canvas, 0, 0, w, h, 0, 0, tw, th);
  const d = fx.getImageData(0, 0, tw, th).data, out = new Float32Array(cols * rows * 3);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    let sr = 0, sg = 0, sb = 0;
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) { const p = ((r * S + y) * tw + c * S + x) * 4; sr += d[p]; sg += d[p + 1]; sb += d[p + 2]; }
    const o = (r * cols + c) * 3; out[o] = sr / (S * S); out[o + 1] = sg / (S * S); out[o + 2] = sb / (S * S);
  }
  return out;
}
// A touch of contrast and colour so the face reads at tile size; tile tones only span about L 10 to 90
function toLab(rgbF, n) {
  const lab = new Float32Array(n * 3), tmp = [0, 0, 0]; let sum = 0;
  for (let i = 0; i < n; i++) { rgb2lab(rgbF[i * 3], rgbF[i * 3 + 1], rgbF[i * 3 + 2], tmp); lab[i * 3] = tmp[0]; lab[i * 3 + 1] = tmp[1]; lab[i * 3 + 2] = tmp[2]; sum += tmp[0]; }
  const mean = sum / n, cont = 1.06, chroma = 1.1, out = new Uint8Array(n * 3), rt = [0, 0, 0];
  for (let i = 0; i < n; i++) {
    const L = clamp(mean + (lab[i * 3] - mean) * cont, 4, 92); lab[i * 3] = L; lab[i * 3 + 1] *= chroma; lab[i * 3 + 2] *= chroma;
    lab2rgb(L, lab[i * 3 + 1], lab[i * 3 + 2], rt); out[i * 3] = rt[0]; out[i * 3 + 1] = rt[1]; out[i * 3 + 2] = rt[2];
  }
  return { lab, rgb: out };
}

// ------------------------------------------------------------------------------------------------ matching (worker, with a main-thread fallback)
let tmr = 0;
function rebuildSoon() { clearTimeout(tmr); tmr = setTimeout(() => rebuild(), 160); }
async function rebuild(first) {
  if (!img || !meta) return;
  const { cols, rows } = gridSize();
  if (opt.focusAuto && needsFocus()) { opt.focus = autoFocusPos(); $('#msFocus').value = opt.focus; }
  syncOut(); $('#msFocusRow').hidden = !needsFocus();
  const rgbF = sampleCells(cols, rows), adj = toLab(rgbF, cols * rows), w = importance(adj.lab, cols, rows);
  runMatch({ cols, rows, lab: adj.lab, w, rgb: adj.rgb, shape: opt.shape, first: !!first });
}
// How much each cell matters for the likeness: edges (where the face and outline live) and the middle of the picture count more.
function importance(lab, cols, rows) {
  const n = cols * rows, g = new Float32Array(n), w = new Float32Array(n);
  const at = (r, c) => { r = clamp(r, 0, rows - 1); c = clamp(c, 0, cols - 1); const i = (r * cols + c) * 3; return [lab[i], lab[i + 1], lab[i + 2]]; };
  let mx = 1e-6;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const a = at(r, c); let d = 0;
    for (const [dr, dc] of [[0, 1], [1, 0], [0, -1], [-1, 0]]) { const b = at(r + dr, c + dc); d = Math.max(d, Math.hypot(a[0] - b[0], (a[1] - b[1]) * 0.7, (a[2] - b[2]) * 0.7)); }
    g[r * cols + c] = d; if (d > mx) mx = d;
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    let e = 0, m = 0; for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) { const rr = clamp(r + dr, 0, rows - 1), cc = clamp(c + dc, 0, cols - 1); e += g[rr * cols + cc]; m++; }
    e = Math.min(1, (e / m) / (mx * 0.45));
    const dx = (c + 0.5) / cols - 0.5, dy = (r + 0.5) / rows - 0.5, centre = Math.exp(-(dx * dx / (0.18 * 0.18) + dy * dy / (0.18 * 0.18)) / 2) ;
    w[r * cols + c] = 1 + 1.6 * e + 0.7 * centre;
  }
  return w;
}
function runMatch(job) {
  if (busy) { pending = job; return; }
  busy = true; $('#msBusy').hidden = false; job.id = ++jobId; job.tok = token; job.t0 = performance.now();
  if (worker && !workerBad) { current = job; worker.postMessage({ type: 'match', id: job.id, lab: job.lab.slice(), w: job.w.slice(), n: job.cols * job.rows }); return; }
  setTimeout(() => {
    fbTl = fbTl || tileLabs(meta, plateSet());
    const r = assignAll(fbTl, job.lab, job.w, job.cols * job.rows); current = job; finish(job, r.tile, r.plate);
  }, 20);
}
let current = null;
function onWorker(e) { const m = e.data; if (m.type === 'done' && current && m.id === current.id) finish(current, m.tile, m.plate); }
function finish(job, tile, plate) {
  busy = false; window.__mosaicMatchMs = Math.round(performance.now() - job.t0);
  if (job.tok !== token || !root) return;
  const plates = plateSet();
  R = { cols: job.cols, rows: job.rows, tile, plate, rgb: job.rgb, plates, plateStyle: plates.map((p) => `rgb(${p[0]},${p[1]},${p[2]})`), tint: opt.tint / 100, overview: null, ovDirty: true, shape: job.shape };
  R.cellStyle = new Array(job.cols * job.rows); for (let i = 0; i < R.cellStyle.length; i++) R.cellStyle[i] = `rgb(${job.rgb[i * 3]},${job.rgb[i * 3 + 1]},${job.rgb[i * 3 + 2]})`;
  layout(job.first || !view.w); markOverview(); dirty = true; schedule();
  if (pending) { const p = pending; pending = null; runMatch(p); } else $('#msBusy').hidden = true;
}

// ------------------------------------------------------------------------------------------------ painting
// Draw the cells that are visible. cell = pixels per cell, (ox, oy) = where cell (0,0) starts.
function paint(ctx, R, cell, ox, oy, W, H, bg = BG) {
  ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
  const { cols, rows, tile, plate, plateStyle } = R, tc = meta.cols;
  const c0 = clamp(Math.floor(-ox / cell), 0, cols), c1 = clamp(Math.ceil((W - ox) / cell), 0, cols), r0 = clamp(Math.floor(-oy / cell), 0, rows), r1 = clamp(Math.ceil((H - oy) / cell), 0, rows);
  ctx.imageSmoothingEnabled = cell < T * 0.98; ctx.imageSmoothingQuality = 'high';
  const xs = new Int32Array(c1 - c0 + 1); for (let c = c0; c <= c1; c++) xs[c - c0] = Math.round(ox + c * cell);
  let last = -1;
  for (let r = r0; r < r1; r++) {
    const y0 = Math.round(oy + r * cell), y1 = Math.round(oy + (r + 1) * cell), h = y1 - y0;
    for (let c = c0; c < c1; c++) {
      const i = r * cols + c, x0 = xs[c - c0], w = xs[c - c0 + 1] - x0, k = tile[i], p = plate[i];
      if (p !== last) { ctx.fillStyle = plateStyle[p]; last = p; }
      ctx.fillRect(x0, y0, w, h);
      ctx.drawImage(atlas, (k % tc) * T, ((k / tc) | 0) * T, T, T, x0, y0, w, h);
    }
  }
  if (R.tint > 0) {
    ctx.globalAlpha = R.tint;
    for (let r = r0; r < r1; r++) {
      const y0 = Math.round(oy + r * cell), h = Math.round(oy + (r + 1) * cell) - y0;
      for (let c = c0; c < c1; c++) { const x0 = xs[c - c0]; ctx.fillStyle = R.cellStyle[r * cols + c]; ctx.fillRect(x0, y0, xs[c - c0 + 1] - x0, h); }
    }
    ctx.globalAlpha = 1;
  }
}
function markOverview() { if (R) { R.ovDirty = true; R.overview = null; } }
function overviewCell() { return clamp(Math.floor(3000 / Math.max(R.cols, R.rows)), 8, 32); }
function getOverview() {
  if (R.overview && !R.ovDirty) return R.overview;
  const c = overviewCell(), cv = document.createElement('canvas'); cv.width = R.cols * c; cv.height = R.rows * c;
  paint(cv.getContext('2d'), R, c, 0, 0, cv.width, cv.height); R.overview = cv; R.ovDirty = false; return cv;
}
// one frame onto any canvas context: cell px size + offset; uses the prebuilt overview while tiles are small
function paintFrame(ctx, cell, ox, oy, W, H) {
  if (cell <= overviewCell() * 0.95) {
    const ov = getOverview(); ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H); ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(ov, ox, oy, R.cols * cell, R.rows * cell);
  } else paint(ctx, R, cell, ox, oy, W, H);
}

// ------------------------------------------------------------------------------------------------ viewer (zoom + pan)
function layout(reset) {
  const wrap = $('#msWrap'), cv = $('#msView'); if (!wrap || !R) return;
  const maxW = wrap.parentElement.clientWidth || 720, ratio = R.cols / R.rows;
  const maxH = Math.max(320, Math.round(innerHeight * 0.78));
  let w = maxW, h = w / ratio; if (h > maxH) { h = maxH; w = h * ratio; }
  wrap.style.width = Math.round(w) + 'px'; wrap.style.height = Math.round(h) + 'px';
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
  view.w = w; view.h = h; view.dpr = dpr; view.fit = w / R.cols;
  if (reset) { view.z = 1; view.ox = 0; view.oy = 0; } else clampView();
}
function maxZoom() { return Math.max(2, Math.min(view.w, view.h) * 0.9 / view.fit); }
function clampView() {
  const cell = view.fit * view.z, mw = R.cols * cell, mh = R.rows * cell;
  view.ox = mw <= view.w ? (view.w - mw) / 2 : clamp(view.ox, view.w - mw, 0); view.oy = mh <= view.h ? (view.h - mh) / 2 : clamp(view.oy, view.h - mh, 0);
}
function zoomTo(z, px, py, smooth) {
  z = clamp(z, 1, maxZoom()); const z0 = view.z;
  const apply = (zz) => { const k = zz / view.z, ox = px - (px - view.ox) * k, oy = py - (py - view.oy) * k; view.z = zz; view.ox = ox; view.oy = oy; clampView(); dirty = true; schedule(); };
  if (!smooth) return apply(z);
  const t0 = performance.now(), D = 260, my = token;
  const step = (t) => { if (my !== token) return; const u = clamp((t - t0) / D, 0, 1), e = 1 - Math.pow(1 - u, 3); apply(z0 * Math.pow(z / z0, e)); if (u < 1) requestAnimationFrame(step); };
  requestAnimationFrame(step);
}
function zoomBy(f, px, py, smooth) { zoomTo(view.z * f, px, py, smooth); }
function bindView() {
  const cv = $('#msView'), wrap = $('#msWrap'), pts = new Map(); let pinch = null, moved = 0, downAt = null;
  cv.addEventListener('wheel', (e) => { if (!R) return; e.preventDefault(); const r = cv.getBoundingClientRect(); zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0016)), e.clientX - r.left, e.clientY - r.top); }, { passive: false });
  cv.addEventListener('pointerdown', (e) => { if (!R) return; cv.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); moved = 0; downAt = { x: e.clientX, y: e.clientY }; if (pts.size === 2) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: view.z }; } });
  cv.addEventListener('pointermove', (e) => {
    if (!R) return; const r = cv.getBoundingClientRect(), p = pts.get(e.pointerId);
    if (!p) { hover(e.clientX - r.left, e.clientY - r.top, e); return; }
    if (pts.size === 2 && pinch) {
      pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y);
      const mx = (a.x + b.x) / 2 - r.left, my = (a.y + b.y) / 2 - r.top; zoomTo(pinch.z * d / pinch.d, mx, my); moved += 9; return;
    }
    const dx = e.clientX - p.x, dy = e.clientY - p.y; moved += Math.abs(dx) + Math.abs(dy); p.x = e.clientX; p.y = e.clientY;
    if (view.z > 1.001) { view.ox += dx; view.oy += dy; clampView(); dirty = true; schedule(); }
  });
  const up = (e) => {
    const was = pts.has(e.pointerId); pts.delete(e.pointerId); if (pts.size < 2) pinch = null;
    if (was && moved < 6 && downAt && e.type === 'pointerup') { const r = cv.getBoundingClientRect(); const c = cellAt(e.clientX - r.left, e.clientY - r.top); if (c >= 0) { focusCell = c; if (e.pointerType !== 'mouse') hover(e.clientX - r.left, e.clientY - r.top, e, true); } }
  };
  cv.addEventListener('pointerup', up); cv.addEventListener('pointercancel', up);
  cv.addEventListener('pointerleave', () => { hoverCell = -1; $('#msChip').hidden = true; });
  cv.addEventListener('dblclick', (e) => { if (!R) return; const r = cv.getBoundingClientRect(); const target = view.z > 1.5 ? 1 : Math.min(maxZoom(), 56 / view.fit); zoomTo(target, e.clientX - r.left, e.clientY - r.top, true); });
  cv.addEventListener('keydown', () => {});
  if (!ro) { ro = new ResizeObserver(() => { if (R && root && !root.hidden) { const was = view.z; layout(false); dirty = true; schedule(); } }); }
  ro.observe(wrap.parentElement);
}
function cellAt(x, y) { if (!R) return -1; const cell = view.fit * view.z, c = Math.floor((x - view.ox) / cell), r = Math.floor((y - view.oy) / cell); return c >= 0 && r >= 0 && c < R.cols && r < R.rows ? r * R.cols + c : -1; }
function hover(x, y, e, force) {
  const chip = $('#msChip'), cell = view.fit * view.z;
  if (cell < 22 && !force) { chip.hidden = true; return; }
  const i = cellAt(x, y); if (i < 0) { chip.hidden = true; return; }
  hoverCell = i; chip.textContent = 'Pocket #' + meta.ids[R.tile[i]]; chip.hidden = false;
  chip.style.left = clamp(x + 14, 6, view.w - 110) + 'px'; chip.style.top = clamp(y + 14, 6, view.h - 34) + 'px';
}
function schedule() { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; if (!dirty || !R) return; dirty = false; const cv = $('#msView'); if (!cv) return; const ctx = cv.getContext('2d'); const d = view.dpr; paintFrame(ctx, view.fit * view.z * d, view.ox * d, view.oy * d, cv.width, cv.height); if (view.z > 1.01) $('#msHint').textContent = 'Double-tap or press Fit to zoom back out.'; else $('#msHint').textContent = 'Scroll or pinch to zoom in until every dot is a Pocket. Drag to move around.'; }); }

// ------------------------------------------------------------------------------------------------ export
function exportDims() {
  const o = sizeList().find((x) => x.v === $('#msSize').value) || sizeList()[2] || sizeList()[0];
  if (o.bars) { const cell = o.w / R.cols, mh = R.rows * cell; return { w: o.w, h: o.h, cell, ox: 0, oy: (o.h - mh) / 2, tag: '1500x500' }; }   // whole mosaic kept, plain bars above and below
  return { w: o.w, h: o.h, cell: o.cell, ox: 0, oy: 0, tag: `${o.w}x${o.h}` };
}
function renderPng() {
  const d = exportDims(), cv = document.createElement('canvas'); cv.width = d.w; cv.height = d.h;
  paint(cv.getContext('2d'), R, d.cell, d.ox, d.oy, d.w, d.h);
  return new Promise((res) => cv.toBlob(res, 'image/png'));
}
const stamp = () => `pocket-mosaic-${imgName}`;
function save(blob, name) { const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 60000); }
async function downloadPng() { if (!R) return; const b = $('#msPng'), t = b.textContent; b.textContent = 'Rendering…'; b.disabled = true; try { const blob = await renderPng(); const d = exportDims(); save(blob, `${stamp()}-${d.tag}.png`); window.__mosaicExport = { w: d.w, h: d.h, bytes: blob.size }; } finally { b.textContent = t; b.disabled = false; } }
async function sharePng() { if (!R) return; try { const blob = await renderPng(), file = new File([blob], `${stamp()}.png`, { type: 'image/png' }); if (navigator.canShare({ files: [file] })) await navigator.share({ files: [file], title: 'My Pocket mosaic' }); else save(blob, file.name); } catch {} }

// zoom video: one Pocket -> the whole picture (or the reverse), recorded in the browser
function pickMime() { const c = ['video/mp4;codecs=avc1.42E01E', 'video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']; return window.MediaRecorder ? c.find((m) => MediaRecorder.isTypeSupported(m)) : null; }
// The camera: starts on one Pocket and pulls out to the whole picture (or the reverse). Pure function of time, so any frame can be drawn.
function autoFocus() {
  const { cols, rows, rgb } = R, L = (i) => rgb[i * 3] * 0.3 + rgb[i * 3 + 1] * 0.59 + rgb[i * 3 + 2] * 0.11;
  let best = -1, bi = (rows >> 1) * cols + (cols >> 1);
  for (let r = Math.floor(rows * 0.2); r < Math.ceil(rows * 0.8); r++) for (let c = Math.floor(cols * 0.2); c < Math.ceil(cols * 0.8); c++) {
    let m = 0, m2 = 0, n = 0; for (let dr = -1; dr <= 1; dr++) for (let dc = -1; dc <= 1; dc++) { const l = L((r + dr) * cols + c + dc); m += l; m2 += l * l; n++; }
    const v = m2 / n - (m / n) * (m / n), d = Math.hypot(c - cols / 2, r - rows / 2) / cols; const sc = v * (1 - d);
    if (sc > best) { best = sc; bi = r * cols + c; }
  }
  return bi;
}
function zoomRig(rev) {
  const ratio = R.cols / R.rows, wide = ratio >= 1.5;
  let W = wide ? 1600 : ratio >= 1 ? 1080 : Math.round(1080 * ratio), H = Math.round(W / ratio); if (H > 1600) { H = 1600; W = Math.round(H * ratio); } W -= W % 2; H -= H % 2;
  const fitCell = W / R.cols, startCell = Math.min(H * 0.62, W * 0.62);   // one Pocket fills about 60% of the frame
  const fc = focusCell != null ? focusCell : autoFocus();
  const fx = (fc % R.cols) + 0.5, fy = Math.floor(fc / R.cols) + 0.5, mx = R.cols / 2, my = R.rows / 2;
  const DUR = 7000, HOLD0 = 700, HOLD1 = 1300, ZOOM = DUR - HOLD0 - HOLD1, ease = (u) => u * u * (3 - 2 * u);
  const frame = (ctx, ms) => {
    let u = clamp((ms - HOLD0) / ZOOM, 0, 1); if (rev) u = 1 - u;                       // u: 0 = one Pocket, 1 = whole picture
    const e = ease(u), cell = startCell * Math.pow(fitCell / startCell, e), s = ease(Math.pow(u, 0.8));
    const cx = fx + (mx - fx) * s, cy = fy + (my - fy) * s;
    let ox = W / 2 - cx * cell, oy = H / 2 - cy * cell;
    const mw = R.cols * cell, mh = R.rows * cell; if (mw <= W) ox = (W - mw) / 2; else ox = clamp(ox, W - mw, 0); if (mh <= H) oy = (H - mh) / 2; else oy = clamp(oy, H - mh, 0);
    paintFrame(ctx, cell, ox, oy, W, H);
  };
  return { W, H, DUR, rev, frame };
}
async function makeVideo() {
  if (!R || recording) return;
  const mime = pickMime(), btn = $('#msVideo'), box = $('#msVid');
  if (!mime) { box.hidden = false; box.textContent = 'This browser cannot record video here. Download the PNG, or try Chrome or Safari.'; return; }
  recording = true; btn.disabled = true; $('#msPng').disabled = true; const label = btn.textContent;
  try {
  const rig = zoomRig($('#msDir').value === 'in'), { W, H, DUR, rev } = rig, frame = rig.frame;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const ctx = cv.getContext('2d');
  const stream = cv.captureStream(30), chunks = [], rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 7e6 });
  rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
  const done = new Promise((r) => { rec.onstop = r; });
  const frame0 = frame; const frameF = (ms) => frame0(ctx, ms);
  frameF(rev ? DUR : 0); rec.start();
  const t0 = performance.now(), my0 = token; let ticks = 0;
  await new Promise((res) => { const tick = () => { const t = performance.now() - t0; ticks++; if (my0 !== token) return res(); btn.textContent = `Recording ${Math.min(100, Math.round(t / DUR * 100))}%`; frameF(Math.min(t, DUR)); if (t < DUR) requestAnimationFrame(tick); else res(); }; requestAnimationFrame(tick); });
  frameF(rev ? 0 : DUR); await new Promise((r) => setTimeout(r, 120)); rec.stop(); await done; stream.getTracks().forEach((t) => t.stop());
  recording = false; btn.disabled = false; $('#msPng').disabled = false; btn.textContent = label;
  if (my0 !== token) return;
  const type = mime.split(';')[0], ext = type.includes('mp4') ? 'mp4' : 'webm', blob = new Blob(chunks, { type });
  if (lastVideoUrl) URL.revokeObjectURL(lastVideoUrl); lastVideoUrl = URL.createObjectURL(blob);
  box.hidden = false;
  box.innerHTML = `<video src="${lastVideoUrl}" controls loop muted playsinline></video><a class="ms-btn ghost" href="${lastVideoUrl}" download="${stamp()}-zoom.${ext}">Save ${ext.toUpperCase()} · ${(blob.size / 1048576).toFixed(1)} MB</a>${ext === 'webm' ? '<small>This browser saves WebM. Safari on iPhone and recent Chrome save MP4, which X accepts.</small>' : ''}`;
  window.__mosaicVideo = { type, bytes: blob.size, w: W, h: H, ticks, ms: Math.round(performance.now() - t0) };
  const v = $('video', box); v.play().catch(() => {});
  try { const a = $('a', box); a.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch {}
  } catch (e) {
    box.hidden = false; box.textContent = 'Could not record the video in this browser. The PNG download still works.';
  } finally { recording = false; btn.disabled = false; $('#msPng').disabled = false; btn.textContent = label; }
}

// ------------------------------------------------------------------------------------------------ route entry / exit
export function openMosaic() {
  root = document.getElementById('mosaic'); if (!root) return;
  token++; R = null; img = null; busy = false; pending = null;
  paintShell(); loadAssets().catch(() => { const e = $('#msErr'); if (e) e.textContent = 'Could not load the Pocket tiles. Check your connection and try again.'; });
  window.__mosaic = { get result() { return R; }, get view() { return view; }, opt, async load(file) { await takeFile(file); }, ready: () => !!R && !busy, done: () => !!R && !busy && !pending, zoomTo, layout, rebuild, zoomRig, setFocus: (c) => { focusCell = c; } };
  setTimeout(() => $('#msDrop')?.focus?.({ preventScroll: true }), 0);
}
export function closeMosaic() {
  token++;
  document.removeEventListener('dragenter', onDrag); document.removeEventListener('dragover', onDrag); document.removeEventListener('drop', onDrop); document.removeEventListener('paste', onPaste);
  if (ro) { ro.disconnect(); }
  if (lastVideoUrl) { URL.revokeObjectURL(lastVideoUrl); lastVideoUrl = null; }
  if (root) root.innerHTML = '';
  R = null; img = null; busy = false; pending = null; recording = false; window.__mosaic = null;
}
