// Pocket Mosaic: rebuild any picture out of the 2,500 real Pocket sprites, matched by colour.
// 100% in the browser. The picture is never uploaded. Free: canvas, a worker and MediaRecorder only.
import { T, rgb2lab, lab2rgb } from './mosaic-match.js?v=20261208mo3';
import { prep, assignAll } from './mosaic-assign.js?v=20261208mo3';

const V = '20261208mo3';
const N = 2500; // every Pocket, once
const $ = (s, el = document) => el.querySelector(s);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const BG = '#150d08', GROUT = '#100a06';

let root = null, token = 0;
let meta = null, atlas = null, loading = null, worker = null, workerBad = false, jobId = 0, pending = null, busy = false, fbP = null;
let img = null, imgName = 'photo'; // decoded source picture
let opt = { shape: 'square', like: 65, zoom: 100, fx: 50, fy: 40, auto: true };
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
    try { worker = new Worker('/mosaic-worker.js?v=' + V, { type: 'module' }); worker.postMessage({ type: 'init', meta: { cov: m.cov, rgb: m.rgb, stage: m.stage } }); worker.onmessage = onWorker; worker.onerror = () => { workerBad = true; worker = null; if (pending) { const p = pending; pending = null; busy = false; runMatch(p); } }; }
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
        <div class="ms-ctl"><span class="ms-lab">Zoom <output id="msZoomOut">100%</output></span>
          <input type="range" id="msZoom" min="100" max="300" step="5" value="100" aria-label="Zoom into the picture"></div>
        <div class="ms-ctl" id="msFxRow" hidden><span class="ms-lab">Move left / right</span>
          <input type="range" id="msFx" min="0" max="100" value="50" aria-label="Move the crop left or right"></div>
        <div class="ms-ctl" id="msFyRow" hidden><span class="ms-lab">Move up / down</span>
          <input type="range" id="msFy" min="0" max="100" value="40" aria-label="Move the crop up or down"></div>
        <div class="ms-ctl"><span class="ms-lab">Likeness <output id="msLikeOut">65%</output></span>
          <input type="range" id="msLike" min="0" max="100" step="1" value="65" aria-label="How closely the colours follow your picture"></div>
        <div class="ms-actions">
          <div class="ms-row"><select id="msSize" aria-label="Download size"></select><button type="button" class="ms-btn" id="msPng">Download PNG</button></div>
          <div class="ms-row"><button type="button" class="ms-btn ghost" id="msVideo">Zoom video</button><select id="msDir" aria-label="Zoom direction"><option value="out">Zoom out</option><option value="in">Zoom in</option></select></div>
          <div class="ms-row"><button type="button" class="ms-btn ghost" id="msShare" hidden>Share</button><button type="button" class="ms-btn ghost" id="msNew">New picture</button></div>
          <div class="ms-vid" id="msVid" hidden></div>
        </div>
        <p class="ms-foot">Every tile is a real Pocket. Matched on your device, nothing uploaded.</p>
      </aside>
    </div>
    <p class="ms-foot ms-foot-bot">A free Pocket Viewer tool. Unofficial, not affiliated with Pocket Pad. <a href="#/soil">Back to Pocket Viewer</a></p>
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
  const sl = (id, key, after) => { const el = $(id); el.addEventListener('input', () => { opt[key] = Number(el.value); after(); }); };
  sl('#msLike', 'like', () => { syncOut(); dirty = true; schedule(); });
  sl('#msZoom', 'zoom', () => { opt.auto = true; rebuildSoon(); });
  sl('#msFx', 'fx', () => { opt.auto = false; rebuildSoon(); });
  sl('#msFy', 'fy', () => { opt.auto = false; rebuildSoon(); });
  $('#msPng').addEventListener('click', downloadPng);
  $('#msVideo').addEventListener('click', makeVideo);
  const sh = $('#msShare'); if (navigator.canShare && navigator.share) { sh.hidden = false; sh.addEventListener('click', sharePng); }
  const z = root.querySelector('.ms-zoom'); z.addEventListener('click', (e) => { const b = e.target.closest('button[data-z]'); if (!b) return; if (b.dataset.z === 'fit') zoomTo(1, view.w / 2, view.h / 2, true); else zoomBy(b.dataset.z === 'in' ? 1.8 : 1 / 1.8, view.w / 2, view.h / 2, true); });
  bindView();
  setSizes(); syncRanges();
}
function syncRanges() { $('#msLike').value = opt.like; $('#msZoom').value = opt.zoom; $('#msFx').value = opt.fx; $('#msFy').value = opt.fy; syncOut(); }
function syncOut() {
  $('#msLikeOut').textContent = opt.like + '%'; $('#msZoomOut').textContent = opt.zoom + '%';
  if (img) { const s = cropSlack(); $('#msFxRow').hidden = !s.x; $('#msFyRow').hidden = !s.y; }
}
// Export sizes. The grid is fixed, so a size is just a whole number of pixels per tile.
function sizeList() {
  const { cols, rows } = gridSize(), long = Math.max(cols, rows), mk = (px, label) => { const c = Math.max(2, Math.round(px / long)); return { v: String(px), w: cols * c, h: rows * c, cell: c, label: label || `${cols * c} × ${rows * c}` }; };
  if (opt.shape === 'square') return [mk(400, '400 × 400 · X profile'), mk(1000), mk(2000), mk(4000)];
  if (opt.shape === 'header') return [{ v: 'x1500', w: 1500, h: 500, cell: 15, bars: true, label: '1500 × 500 · X header, framed' }, mk(2000), mk(4000)];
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
    focusCell = null; opt.auto = true; opt.zoom = 100;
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
function baseWin() { const ratio = shapeRatio(), iw = img.width, ih = img.height; return iw / ih > ratio ? { w: ih * ratio, h: ih } : { w: iw, h: iw / ratio }; }
function cropSlack() { const b = baseWin(), z = opt.zoom / 100; return { x: img.width - b.w / z > 2, y: img.height - b.h / z > 2 }; }
function cropRect() { const b = baseWin(), z = opt.zoom / 100, w = b.w / z, h = b.h / z; return { x: (img.width - w) * opt.fx / 100, y: (img.height - h) * opt.fy / 100, w, h }; }
// Where to put the crop: the window with the most detail, leaning to the upper middle (where faces sit).
function autoCrop() {
  const iw = img.width, ih = img.height, S = 96, k = S / Math.max(iw, ih), wd = Math.max(8, Math.round(iw * k)), ht = Math.max(8, Math.round(ih * k));
  const cv = document.createElement('canvas'); cv.width = wd; cv.height = ht; const cx = cv.getContext('2d', { willReadFrequently: true });
  cx.fillStyle = '#1d130d'; cx.fillRect(0, 0, wd, ht); cx.drawImage(img, 0, 0, wd, ht);
  const d = cx.getImageData(0, 0, wd, ht).data, lum = (x, y) => { const p = (y * wd + x) * 4; return d[p] * 0.3 + d[p + 1] * 0.59 + d[p + 2] * 0.11; };
  const I = new Float64Array((wd + 1) * (ht + 1));
  for (let y = 0; y < ht; y++) { let row = 0; for (let x = 0; x < wd; x++) { const e = (x > 0 && y > 0 && x < wd - 1 && y < ht - 1) ? Math.hypot(lum(x + 1, y) - lum(x - 1, y), lum(x, y + 1) - lum(x, y - 1)) : 0; row += e; I[(y + 1) * (wd + 1) + x + 1] = I[y * (wd + 1) + x + 1] + row; } }
  const b = baseWin(), z = opt.zoom / 100, ww = (b.w / z) * k, hh = (b.h / z) * k;
  let best = [50, 40], bs = -1;
  for (let fy = 0; fy <= 100; fy += 4) for (let fx = 0; fx <= 100; fx += 4) {
    const x0 = Math.round((wd - ww) * fx / 100), y0 = Math.round((ht - hh) * fy / 100), x1 = Math.min(wd, Math.round(x0 + ww)), y1 = Math.min(ht, Math.round(y0 + hh));
    const sum = I[y1 * (wd + 1) + x1] - I[y0 * (wd + 1) + x1] - I[y1 * (wd + 1) + x0] + I[y0 * (wd + 1) + x0];
    const mx = (x0 + ww / 2) / wd, my = (y0 + hh / 2) / ht, dist = Math.hypot(mx - 0.5, (my - 0.4) * 1.2);
    const sc = sum * Math.max(0.05, 1 - 1.3 * dist); if (sc > bs) { bs = sc; best = [fx, fy]; }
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
  if (opt.auto) { const [fx, fy] = autoCrop(); opt.fx = fx; opt.fy = fy; $('#msFx').value = fx; $('#msFy').value = fy; }
  syncOut();
  const rgbF = sampleCells(cols, rows), adj = toLab(rgbF, cols * rows), w = importance(adj.lab, cols, rows);
  runMatch({ cols, rows, lab: adj.lab, rgb: adj.rgb, w, photo: photoCanvas(), shape: opt.shape, first: !!first });
}
// the cropped picture itself, laid softly over the mosaic for fine detail (eyes, outlines)
function photoCanvas() {
  const cr = cropRect(), k = Math.min(1, 1400 / Math.max(cr.w, cr.h)), cv = document.createElement('canvas'); cv.width = Math.max(2, Math.round(cr.w * k)); cv.height = Math.max(2, Math.round(cr.h * k));
  const cx = cv.getContext('2d'); cx.fillStyle = '#1d130d'; cx.fillRect(0, 0, cv.width, cv.height); cx.imageSmoothingQuality = 'high'; cx.drawImage(img, cr.x, cr.y, cr.w, cr.h, 0, 0, cv.width, cv.height); return cv;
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
    const dx = (c + 0.5) / cols - 0.5, dy = (r + 0.5) / rows - 0.5, centre = Math.exp(-(dx * dx + dy * dy) / (2 * 0.18 * 0.18));
    w[r * cols + c] = 1 + 1.6 * e + 0.7 * centre;
  }
  return w;
}
function runMatch(job) {
  if (busy) { pending = job; return; }
  busy = true; $('#msBusy').hidden = false; job.id = ++jobId; job.tok = token; job.t0 = performance.now();
  const tgt = new Float32Array(job.rgb.length); for (let i = 0; i < tgt.length; i++) tgt[i] = job.rgb[i];
  if (worker && !workerBad) { current = job; worker.postMessage({ type: 'match', id: job.id, tgt, w: job.w.slice(), cols: job.cols, rows: job.rows }, [tgt.buffer]); return; }
  setTimeout(() => { fbP = fbP || prep(meta); const r = assignAll(fbP, tgt, job.w, job.cols, job.rows); current = job; done(job, r); }, 20);
}
let current = null;
function onWorker(e) { const m = e.data; if (m.type === 'done' && current && m.id === current.id) done(current, m); }
function done(job, r) {
  busy = false; window.__mosaicMatchMs = Math.round(performance.now() - job.t0); window.__mosaicTimes = r.t || null;
  if (job.tok !== token || !root) return;
  const n = job.cols * job.rows, bgStyle = new Array(n), tgtStyle = new Array(n);
  for (let i = 0; i < n; i++) { bgStyle[i] = `rgb(${r.bg[i * 3]},${r.bg[i * 3 + 1]},${r.bg[i * 3 + 2]})`; tgtStyle[i] = `rgb(${job.rgb[i * 3]},${job.rgb[i * 3 + 1]},${job.rgb[i * 3 + 2]})`; }
  R = { cols: job.cols, rows: job.rows, tile: r.tile, bg: r.bg, tone: r.tone, rgb: job.rgb, bgStyle, tgtStyle, photo: job.photo, shape: job.shape };
  layout(job.first || !view.w); dirty = true; schedule();
  if (pending) { const p = pending; pending = null; runMatch(p); } else $('#msBusy').hidden = true;
}

// ------------------------------------------------------------------------------------------------ painting
// Draw the tiles that are visible: dark grout, a rounded backdrop per tile, the real sprite, a touch of the picture's colour,
// then the picture itself very softly over everything. cell = pixels per tile, (ox, oy) = where tile (0,0) starts.
function rr(ctx, x, y, w, h, r) {
  if (r <= 0.5) { ctx.beginPath(); ctx.rect(x, y, w, h); return; }
  ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
const fadeFor = (cell, dpr) => clamp(1 - (cell / dpr - 30) / 150, 0.3, 1);   // photo veil thins out as you zoom in on single Pockets
function paint(ctx, R, cell, ox, oy, W, H, o = {}) {
  const like = opt.like / 100, fade = o.fade ?? 1, { cols, rows, tile, bg, tone, bgStyle, tgtStyle } = R, tc = meta.cols;
  ctx.fillStyle = BG; ctx.fillRect(0, 0, W, H);
  const mx0 = ox, my0 = oy, mw = cols * cell, mh = rows * cell;
  ctx.fillStyle = GROUT; ctx.fillRect(mx0, my0, mw, mh);
  const gap = cell >= 9 ? Math.max(1, Math.round(cell * 0.045)) : 0, rad = cell >= 12 ? cell * 0.14 : 0;
  const c0 = clamp(Math.floor(-ox / cell), 0, cols), c1 = clamp(Math.ceil((W - ox) / cell), 0, cols), r0 = clamp(Math.floor(-oy / cell), 0, rows), r1 = clamp(Math.ceil((H - oy) / cell), 0, rows);
  ctx.imageSmoothingEnabled = cell < T * 0.98; ctx.imageSmoothingQuality = 'high';
  for (let r = r0; r < r1; r++) {
    const y0 = Math.round(oy + r * cell), y1 = Math.round(oy + (r + 1) * cell);
    for (let c = c0; c < c1; c++) {
      const i = r * cols + c, x0 = Math.round(ox + c * cell), x1 = Math.round(ox + (c + 1) * cell), k = tile[i], g2 = gap / 2;
      ctx.fillStyle = bgStyle[i]; rr(ctx, x0 + g2, y0 + g2, x1 - x0 - gap, y1 - y0 - gap, rad); ctx.fill();
      ctx.drawImage(atlas, (k % tc) * T, ((k / tc) | 0) * T, T, T, x0, y0, x1 - x0, y1 - y0);
      const a = tone[i] / 255 * like * 0.8;
      if (a > 0.015) { ctx.globalAlpha = a; ctx.fillStyle = tgtStyle[i]; rr(ctx, x0 + g2, y0 + g2, x1 - x0 - gap, y1 - y0 - gap, rad); ctx.fill(); ctx.globalAlpha = 1; }
    }
  }
  const pa = like * 0.36 * fade;
  if (pa > 0.01 && R.photo) { ctx.save(); ctx.beginPath(); ctx.rect(Math.max(0, mx0), Math.max(0, my0), Math.min(W, mw), Math.min(H, mh)); ctx.clip(); ctx.globalAlpha = pa; ctx.imageSmoothingEnabled = true; ctx.drawImage(R.photo, mx0, my0, mw, mh); ctx.restore(); ctx.globalAlpha = 1; }
}
const paintFrame = paint;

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
function schedule() { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; if (!dirty || !R) return; dirty = false; const cv = $('#msView'); if (!cv) return; const ctx = cv.getContext('2d'); const d = view.dpr; paint(ctx, R, view.fit * view.z * d, view.ox * d, view.oy * d, cv.width, cv.height, { fade: fadeFor(view.fit * view.z * d, d) }); if (view.z > 1.01) $('#msHint').textContent = 'Double-tap or press Fit to zoom back out.'; else $('#msHint').textContent = 'Scroll or pinch to zoom in until every dot is a Pocket. Drag to move around.'; }); }

// ------------------------------------------------------------------------------------------------ export
function exportDims() {
  const o = sizeList().find((x) => x.v === $('#msSize').value) || sizeList()[2] || sizeList()[0];
  return { w: o.w, h: o.h, cell: o.cell, tag: o.bars ? '1500x500' : `${o.w}x${o.h}`, frame: !!o.bars };
}
// X header (3:1) cannot hold exactly 2,500 square tiles, so the whole 4:1 mosaic sits framed on a soft glow of its own colours.
function paintFramed(ctx, W, H) {
  const m = 46, cell = (W - 2 * m) / R.cols, mh = R.rows * cell, ox = m, oy = (H - mh) / 2;
  const s1 = document.createElement('canvas'); s1.width = Math.max(4, R.cols >> 2); s1.height = Math.max(2, R.rows >> 2); const x1 = s1.getContext('2d');
  const s0 = document.createElement('canvas'); s0.width = R.cols; s0.height = R.rows; const x0 = s0.getContext('2d'), id = x0.createImageData(R.cols, R.rows);
  for (let i = 0; i < R.cols * R.rows; i++) { id.data[i * 4] = R.rgb[i * 3]; id.data[i * 4 + 1] = R.rgb[i * 3 + 1]; id.data[i * 4 + 2] = R.rgb[i * 3 + 2]; id.data[i * 4 + 3] = 255; }
  x0.putImageData(id, 0, 0); x1.imageSmoothingQuality = 'high'; x1.drawImage(s0, 0, 0, s1.width, s1.height);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high'; ctx.drawImage(s1, 0, 0, W, H);
  ctx.fillStyle = 'rgba(14,8,5,.5)'; ctx.fillRect(0, 0, W, H);
  const g = ctx.createRadialGradient(W / 2, H / 2, H * 0.2, W / 2, H / 2, W * 0.62); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, 'rgba(0,0,0,.55)'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.save(); ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 34; ctx.shadowOffsetY = 8; ctx.fillStyle = GROUT; rr(ctx, ox, oy, R.cols * cell, mh, 10); ctx.fill(); ctx.restore();
  ctx.save(); rr(ctx, ox, oy, R.cols * cell, mh, 10); ctx.clip();
  const c2 = document.createElement('canvas'); c2.width = Math.ceil(R.cols * cell); c2.height = Math.ceil(mh); paint(c2.getContext('2d'), R, cell, 0, 0, c2.width, c2.height, { fade: 1 });
  ctx.drawImage(c2, ox, oy); ctx.restore();
  ctx.strokeStyle = 'rgba(243,230,207,.16)'; ctx.lineWidth = 1; rr(ctx, ox + 0.5, oy + 0.5, R.cols * cell - 1, mh - 1, 10); ctx.stroke();
}
function renderPng() {
  const d = exportDims(), cv = document.createElement('canvas'); cv.width = d.w; cv.height = d.h; const ctx = cv.getContext('2d');
  if (d.frame) paintFramed(ctx, d.w, d.h); else paint(ctx, R, d.cell, 0, 0, d.w, d.h, { fade: 1 });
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
    paint(ctx, R, cell, ox, oy, W, H, { fade: fadeFor(cell, 1) });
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
