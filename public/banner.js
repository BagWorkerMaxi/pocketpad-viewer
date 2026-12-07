// Pocket profile banners (preview): a 1500×500 X header and a 400×400 profile picture,
// drawn on canvas from the Pocket's live atlas art and state. No wallet, no paid APIs.
import { pocket, lin, rad, stars, drop, FONTS, RHEX, fmtLeft } from './meme-draw.js';

const HW = 1500, HH = 500, PW = 400, PH = 400;
const DAY = 864e5, CLOCK = 3 * DAY;
const IMG = 'https://api.pocketpad.io/img/pocket';
const SIDE = 140; // keep type clear of mobile side crop
const AVATAR = { cx: 210, cy: 500, r: 188 }; // X's profile photo overlap (bottom-left)

const STYLES = {
  ink: {
    label: 'Ink',
    a: '#20140d', b: '#0c0806', glow: 'rgba(233,165,90,.22)',
    ink: '#f3e6cf', muted: '#b59c7d', faint: '#8a7058', accent: '#e9a55a',
    line: 'rgba(243,230,207,.16)', star: '#fff3d6', grain: 'rgba(255,230,200,.05)',
  },
  paper: {
    label: 'Paper',
    a: '#f6f0e3', b: '#e4d6bf', glow: 'rgba(255,255,255,.55)',
    ink: '#2a1c13', muted: '#7a624c', faint: '#9a826c', accent: '#b56a2e',
    line: 'rgba(42,28,19,.12)', star: '#fff', grain: 'rgba(40,20,8,.04)',
  },
  dusk: {
    label: 'Dusk',
    a: '#1b1634', b: '#0c0a18', glow: 'rgba(242,198,107,.18)',
    ink: '#f4efff', muted: '#b7b0d4', faint: '#8c86ab', accent: '#f2c66b',
    line: 'rgba(244,239,255,.14)', star: '#efe8ff', grain: 'rgba(220,210,255,.06)',
  },
};

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const attr = (p, names, name) => {
  const k = names.indexOf(name); if (k < 0 || !p?.a) return undefined;
  const f = p.a.find((x) => x[0] === k); return f ? f[1] : undefined;
};

let A = null, root = null, styleKey = 'ink', currentId = null, night = false, dirty = 0;

function stageOf(p, now = Date.now()) {
  if (p.seg === 'reveal') {
    const rank = p.rk != null ? `Rank ${Number(p.rk).toLocaleString('en-US')}` : 'Spirit';
    return { k: 'spirit', label: 'Spirit', line: rank, left: null };
  }
  if (p.seg === 'seed') return { k: 'seed', label: 'Seed', line: 'In the soil', left: null };
  const left = p.diesAt != null ? p.diesAt - now : null;
  if (left == null) return { k: 'plant', label: 'Plant', line: 'In the garden', left: null };
  if (left <= 0) return { k: 'withered', label: 'Plant', line: 'Past its clock', left };
  if (left < DAY) return { k: 'wilting', label: 'Plant', line: `Thirsty · ${fmtLeft(left)} left`, left };
  if (left < 2 * DAY) return { k: 'fading', label: 'Plant', line: `${fmtLeft(left)} left`, left };
  return { k: 'healthy', label: 'Plant', line: `${fmtLeft(left)} left`, left };
}

function info(id) {
  const p = A.byId().get(id); if (!p) return null;
  const names = A.traitNames();
  const st = stageOf(p);
  const traits = [];
  if (p.seg === 'reveal') {
    const body = attr(p, names, 'Body'), tier = attr(p, names, 'Tier') || p.s?.tier;
    if (tier) traits.push(tier);
    if (body) traits.push(`${body} body`);
  } else if (p.rarity) traits.push(p.rarity);
  const title = p.seg === 'reveal' ? (p.s?.name || `Pocket #${p.i}`) : (p.kind || `Pocket #${p.i}`);
  return { id: p.i, p, st, traits, title, rarity: p.rarity, night };
}

const imgCache = new Map(), cropCache = new Map();
function loadImg(src) {
  if (!imgCache.has(src)) imgCache.set(src, new Promise((res) => {
    const im = new Image(); im.decoding = 'async';
    im.onload = () => res(im);
    im.onerror = () => { imgCache.delete(src); res(null); };
    im.src = src;
  }));
  return imgCache.get(src);
}
async function spriteOf(id, useNight) {
  const p = A.byId().get(id), at = A.atlas(), sg = at?.segments?.[p.seg], c = sg?.cells?.[id];
  const crop = async (n) => {
    const key = `${p.seg}:${id}:${n}:${c[4]}`;
    if (cropCache.has(key)) return cropCache.get(key);
    const file = n ? sg.night : sg.day;
    const im = await loadImg(`/atlas/${file}?v=${at.v}`); if (!im) return null;
    const cv = document.createElement('canvas'); cv.width = c[2]; cv.height = c[3];
    cv.getContext('2d').drawImage(im, c[0], c[1], c[2], c[3], 0, 0, c[2], c[3]);
    cropCache.set(key, cv); return cv;
  };
  if (c && c[4] === p.c && (!useNight || c[5])) { const cv = await crop(useNight); if (cv) return cv; }
  if (p.c) {
    const im = await loadImg(`/api/img?id=${id}&kind=sprite&stem=${encodeURIComponent(p.c)}${useNight ? '&night=1' : ''}`)
      || await loadImg(`${IMG}/${id}/sprite/${p.c}${useNight ? '-night' : ''}.png`);
    if (im) return im;
  }
  if (c) return crop(false);
  return null;
}

function grain(x, w, h, col, seed) {
  x.save(); x.fillStyle = col;
  for (let i = 0; i < 1400; i++) {
    const n = Math.imul(seed + i * 2654435761, 1597334677) >>> 0;
    const px = n % w, py = (n >>> 12) % h, a = ((n >>> 24) & 15) / 15;
    x.globalAlpha = 0.04 + a * 0.08;
    x.fillRect(px, py, 1 + (n & 1), 1);
  }
  x.restore();
}

function fillBg(x, w, h, st, seed) {
  x.fillStyle = lin(x, 0, 0, 0, h, [[0, st.a], [1, st.b]]);
  x.fillRect(0, 0, w, h);
  x.fillStyle = rad(x, w * 0.72, h * 0.55, 20, Math.max(w, h) * 0.7, [[0, st.glow], [1, 'rgba(0,0,0,0)']]);
  x.fillRect(0, 0, w, h);
  if (st.label === 'Dusk' || st.label === 'Ink') stars(x, seed, Math.round(w / 28), 0, 0, w, h * 0.7, st.star);
  grain(x, w, h, st.grain, seed);
}

function font(fam, weight, size) { return `${weight} ${size}px ${FONTS[fam] || fam}`; }

function drawHeader(x, I, st) {
  x.save();
  x.clearRect(0, 0, HW, HH);
  fillBg(x, HW, HH, st, I.id * 9 + 3);

  // Art lives on the right, clear of the photo overlap and the side crop.
  const artX = 1120, artBase = 455, artH = 390;
  if (I.sprite) {
    pocket(x, I, artX, artBase, artH, { shadow: true, shadowCol: 'rgba(0,0,0,.28)', maxW: 620 });
  }

  const left = SIDE, top = 70, textW = 720;
  x.fillStyle = st.faint;
  x.font = font('sans', 600, 22);
  x.letterSpacing = '0.14em';
  x.fillText('POCKET ALMANAC', left, top);
  x.letterSpacing = '0';

  x.fillStyle = st.muted;
  x.font = font('sans', 600, 28);
  x.fillText('#' + I.id, left, top + 64);

  x.fillStyle = st.ink;
  x.font = font('serif', 600, I.title.length > 18 ? 64 : 76);
  const nameY = top + 150;
  // Shrink the title if it would collide with the art.
  let title = I.title;
  let size = I.title.length > 18 ? 64 : 76;
  x.font = font('serif', 600, size);
  while (size > 40 && x.measureText(title).width > textW) { size -= 2; x.font = font('serif', 600, size); }
  x.fillText(title, left, nameY);

  const thirsty = I.st.k === 'wilting' || I.st.k === 'withered';
  const meta = [I.st.label, I.st.line, ...I.traits].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i);
  x.font = font('sans', 500, 26);
  x.fillStyle = thirsty ? st.accent : st.muted;
  const metaX = thirsty ? left + 36 : left;
  if (thirsty) drop(x, left + 14, nameY + 44, 14, '#7fd4ff');
  x.fillText(meta.join('  ·  '), metaX, nameY + 52);

  if (I.rarity && RHEX[I.rarity]) {
    x.fillStyle = RHEX[I.rarity];
    x.beginPath(); x.arc(left + 8, top + 56, 6, 0, 7); x.fill();
  }

  x.restore();
}

function drawPfp(x, I, st) {
  x.save();
  x.clearRect(0, 0, PW, PH);
  fillBg(x, PW, PH, st, I.id * 13 + 7);
  x.fillStyle = rad(x, 200, 210, 10, 200, [[0, st.glow], [1, 'rgba(0,0,0,0)']]);
  x.fillRect(0, 0, PW, PH);

  // Stay inside the circle X will crop to (inset from the 400×400 square).
  if (I.sprite) {
    pocket(x, I, 200, 318, 268, { shadow: true, shadowCol: 'rgba(0,0,0,.3)', maxW: 268 });
  }

  x.fillStyle = st.muted;
  x.font = font('sans', 600, 22);
  x.textAlign = 'center';
  x.fillText('#' + I.id, 200, 362);
  x.restore();
}

async function fontsReady() {
  try {
    await document.fonts.ready;
    await Promise.all([
      document.fonts.load('600 76px Fraunces'),
      document.fonts.load('600 28px Inter'),
      document.fonts.load('500 26px Inter'),
    ]);
  } catch {}
}

function canvas(w, h) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'); x.imageSmoothingEnabled = false;
  return { c, x };
}

let headerCv = null, pfpCv = null;

async function render() {
  if (!root || !currentId) return;
  const token = ++dirty;
  const base = info(currentId);
  const err = $('.bn-err', root);
  if (!base) {
    if (err) err.textContent = currentId ? `There is no Pocket #${currentId} in this garden.` : '';
    return;
  }
  if (err) err.textContent = '';
  if (A.refresh) { try { await A.refresh(currentId); } catch {} }
  if (token !== dirty) return;
  const I = info(currentId); if (!I) return;
  I.sprite = await spriteOf(currentId, night);
  if (token !== dirty) return;
  await fontsReady();
  if (token !== dirty) return;

  const st = STYLES[styleKey] || STYLES.ink;
  if (!headerCv) headerCv = canvas(HW, HH);
  if (!pfpCv) pfpCv = canvas(PW, PH);
  drawHeader(headerCv.x, I, st);
  drawPfp(pfpCv.x, I, st);

  const hPrev = $('.bn-header', root), pSq = $('.bn-pfp-sq canvas', root), pRd = $('.bn-pfp-round canvas', root);
  if (hPrev) { const x = hPrev.getContext('2d'); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high'; x.clearRect(0, 0, hPrev.width, hPrev.height); x.drawImage(headerCv.c, 0, 0, hPrev.width, hPrev.height); }
  for (const el of [pSq, pRd]) {
    if (!el) continue;
    const x = el.getContext('2d'); x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
    x.clearRect(0, 0, el.width, el.height); x.drawImage(pfpCv.c, 0, 0, el.width, el.height);
  }
  bindDownloads(I);
  window.__bannerExport = () => ({
    id: I.id, style: styleKey, title: I.title, stage: I.st, traits: I.traits,
    header: { w: headerCv.c.width, h: headerCv.c.height, url: headerCv.c.toDataURL('image/png') },
    pfp: { w: pfpCv.c.width, h: pfpCv.c.height, url: pfpCv.c.toDataURL('image/png') },
  });
}

function bindDownloads(I) {
  const mk = (sel, cv, name) => {
    const a = $(sel, root); if (!a || !cv) return;
    cv.toBlob((blob) => {
      if (!blob) return;
      const url = URL.createObjectURL(blob);
      const prev = a.dataset.url; if (prev) URL.revokeObjectURL(prev);
      a.dataset.url = url; a.href = url; a.download = name;
    }, 'image/png');
  };
  mk('[data-dl=header]', headerCv.c, `pocket-${I.id}-header.png`);
  mk('[data-dl=pfp]', pfpCv.c, `pocket-${I.id}-pfp.png`);
}

function go(id) {
  const n = Number(id);
  if (!Number.isInteger(n) || n < 1 || n > 2500) return;
  if (location.hash !== `#/banner/${n}`) location.hash = `#/banner/${n}`;
  else { currentId = n; render(); }
}

function paintShell() {
  root.innerHTML = `
    <div class="bn-shell">
      <div class="bn-bar">
        <form class="bn-go" autocomplete="off">
          <input name="id" type="text" inputmode="numeric" pattern="[0-9]*" maxlength="4" placeholder="Pocket number, 1–2500" aria-label="Pocket number">
          <button type="submit">Show</button>
        </form>
        <div class="bn-styles" role="group" aria-label="Background">
          <span>Background</span>
          ${Object.entries(STYLES).map(([k, v]) => `<button type="button" data-style="${k}" aria-pressed="${k === styleKey}">${esc(v.label)}</button>`).join('')}
        </div>
      </div>
      <p class="bn-err" role="status"></p>
      <p class="bn-note">These images are drawn in your browser from this Pocket’s current art and watering clock. X keeps the file you upload and will not update it if the Pocket changes stage — download again when you want the latest.</p>
      <div class="bn-stage">
        <div class="bn-block">
          <h2>Header · 1500×500</h2>
          <p class="hint">Important type stays out of the bottom-left, where X sits the profile photo, and clear of the sides that mobile may crop. The dashed circle is a guide — it is not in the download.</p>
          <div class="bn-header-wrap">
            <canvas class="bn-header" width="1500" height="500" aria-label="Header preview"></canvas>
            <div class="bn-guide" aria-hidden="true"><i class="crop"></i><i class="avatar"></i></div>
          </div>
          <p class="bn-guide-cap">Dashed circle: where the profile photo overlaps the header on X.</p>
          <div class="bn-actions"><a class="bn-dl" data-dl="header" href="#" download>Download header PNG</a></div>
        </div>
        <div class="bn-block">
          <h2>Profile picture · 400×400</h2>
          <p class="hint">X shows this as a circle. The download is a square, as X asks for.</p>
          <div class="bn-pfp-wrap">
            <div class="bn-pfp-pair">
              <figure class="bn-pfp-round"><canvas width="400" height="400" aria-label="Profile picture, as a circle"></canvas><figcaption>On X</figcaption></figure>
              <figure class="bn-pfp-sq"><canvas width="400" height="400" aria-label="Profile picture, square file"></canvas><figcaption>The file</figcaption></figure>
            </div>
            <div class="bn-actions"><a class="bn-dl" data-dl="pfp" href="#" download>Download profile picture PNG</a></div>
          </div>
        </div>
      </div>
      <p class="bn-foot">Preview of a free Almanac tool. Unofficial, not affiliated with Pocket Pad or X. <a href="#/soil">Back to the almanac</a></p>
    </div>`;
  const form = $('.bn-go', root), input = $('input', form);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const n = Number(String(input.value).replace(/[^\d]/g, ''));
    if (!Number.isInteger(n) || n < 1 || n > 2500) { $('.bn-err', root).textContent = 'Type a Pocket number from 1 to 2500.'; input.focus(); return; }
    go(n);
  });
  root.querySelectorAll('.bn-styles [data-style]').forEach((b) => b.addEventListener('click', () => {
    styleKey = b.dataset.style;
    root.querySelectorAll('.bn-styles [data-style]').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
    render();
  }));
}

export function openBanner(app, id) {
  A = app;
  root = document.getElementById('banner');
  if (!root) return;
  night = !!app.night?.();
  paintShell();
  const n = Number(id);
  currentId = Number.isInteger(n) && n >= 1 && n <= 2500 ? n : null;
  const input = $('input[name=id]', root);
  if (input && currentId) input.value = String(currentId);
  const start = async () => {
    if (currentId) await render();
    else if (input) input.focus();
    try { if (app.ready) await Promise.race([app.ready(), new Promise((r) => setTimeout(r, 8000))]); } catch {}
    if (currentId) await render();
  };
  start();
  window.__bannerFind = (want) => {
    const now = Date.now();
    let wilt = null, dead = null, plant = null, seed = null, spirit = null;
    for (const p of A.byId().values()) {
      const st = stageOf(p, now);
      if (!wilt && st.k === 'wilting') wilt = p.i;
      if (!dead && st.k === 'withered') dead = p.i;
      if (!plant && (st.k === 'healthy' || st.k === 'fading')) plant = p.i;
      if (!seed && st.k === 'seed') seed = p.i;
      if (!spirit && st.k === 'spirit') spirit = p.i;
    }
    if (want === 'thirsty') return wilt || dead;
    if (want === 'withered') return dead;
    if (want === 'plant') return plant;
    if (want === 'seed') return seed;
    if (want === 'spirit') return spirit;
    return { wilt, dead, plant, seed, spirit };
  };
}

export function closeBanner() {
  dirty++;
  if (root) {
    root.querySelectorAll('a.bn-dl[data-url]').forEach((a) => { URL.revokeObjectURL(a.dataset.url); });
    root.innerHTML = '';
  }
  currentId = null;
  window.__bannerExport = null;
  window.__bannerFind = null;
}
