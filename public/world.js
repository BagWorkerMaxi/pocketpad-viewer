// Pocket World — a cozy low-poly 3D garden where you roam as your own Pocket.
//
// Architecture and data flow
// --------------------------
// Entry: public/app.js setWorld() dynamically imports this file (and three.js) only when the
//   visitor opens #/world or taps a World link. The main almanac does not load these assets.
//   openWorld(app, params, hooks) mounts the HUD into #world and starts the loop.
// Data: every Pocket record comes from the host app (app.byId, traitNames, atlas, ready).
//   This file never calls third-party servers. Multiplayer is a separate module (world-mp.js),
//   imported only if the visitor opts in, and talks solely to CFG.MP_URL (empty on previews).
//   Live ownership and plant state are fetched by
//   app.js from the same public endpoints the almanac already uses (/api/live, /api/state);
//   when they arrive, app.js calls syncWorld(). Plot layout (Pockets grouped by wallet) lives
//   in world-data.js. Tuning knobs are in CFG below; see WORLD.md for files, limits and credits.
// Loop: requestAnimationFrame(frame) walks the player, places the camera, ticks sky, labels
//   and the mini-map. A one-minute timer updates the clock and re-syncs plots. The frame loop
//   and that timer pause while the tab is hidden.
// Render: one WebGLRenderer, instanced billboards for up to 2,500 Pockets (seed / plant /
//   spirit atlases), a shared ground, pond and sky dome. Quality (auto/low/med/high) scales
//   pixel ratio, shadows and extra effects.
// UI: skeleton() builds the HUD. Prefs stay in localStorage under world:* keys. Share links
//   are /w/world/<id>?at=&look= and get a World-specific Open Graph card from api/og-world.js.
import * as THREE from './vendor/three.module.min.js';
import { SUPPLY, CELL, POND_R, hash32, rng, stateOf, timeLeft, styleFor, animate, paceOf, layout, patchLayout, attrOf } from './world-data.js?v=20261202t';

// Tunable constants — documented in WORLD.md. Keep these cheap so mid-range phones stay smooth.
const CFG = {
  POLL_MS: 60e3,
  THIRST_MAX: 220,
  PHOTO: { story: [1080, 1920], post: [1080, 1350] },
  // Leave empty on previews and until a Cloudflare Worker is deployed.
  // Localhost then falls back to ws://127.0.0.1:8788/ws (the Node dev server).
  // Multiplayer is left dormant for this launch. The flag stays off so the live
  // site never shows a chooser, an “offline” note, or opens a WebSocket.
  MP_URL: '',
};

const MP_ENABLED = false;
// Quiet community memorial (approved for production). Set false to hide it everywhere; ?memorial=0 also hides it.
const MEMORIAL_ENABLED = true;

const FOG_GLSL = `float worldFog(float dist, float near, float far){
  float t = clamp((dist - near) / max(far - near, 0.001), 0.0, 1.0);
  t = t * t * (3.0 - 1.4 * t);
  return clamp(t, 0.0, 1.0);
}`;
const $ = (s, el = document) => el.querySelector(s);
// Dialog only — the plot chip uses .wd-plot-thirst so a visible 'N thirsty' label cannot swallow WASD.
const thirstPop = (root = W?.root) => (root && $('.wd-pop.wd-thirst', root)) || null;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const short = (a) => a ? a.slice(0, 6) + '…' + a.slice(-4) : '';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, k) => a + (b - a) * k;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const raw = (hex) => [(hex >> 16 & 255) / 255, (hex >> 8 & 255) / 255, (hex & 255) / 255];
const mix3 = (a, b, k) => [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
const SCALE = { seed: 0.05, plant: 0.064, reveal: 0.048 };
const zoomRange = () => (W?.size && W.size.w < W.size.h ? [3.2, 18] : [2.2, 22]);
const clampZoom = (d) => { const [a, b] = zoomRange(); return clamp(d, a, b); };
function lerpAng(a, b, k) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
}
const TINT = { seed: [1, 1, 1], healthy: [1.06, 1.08, 0.98], fading: [1, 0.8, 0.5], wilting: [0.7, 0.4, 0.25], withered: [0.46, 0.35, 0.27], spirit: [1.08, 1.06, 1.18] };
const STAGE_NAME = { seed: 'Seed', plant: 'Plant', reveal: 'Spirit' };
const reduce = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const coarse = () => matchMedia('(pointer: coarse)').matches;
const saveData = () => {
  try { if (navigator.connection && navigator.connection.saveData) return true; } catch {}
  try { return matchMedia('(prefers-reduced-data: reduce)').matches; } catch { return false; }
};
function mpPref() { try { return localStorage.getItem('world:mp') === '1'; } catch { return false; } }
function mpSession() { try { return sessionStorage.getItem('world:mpSession') === '1'; } catch { return false; } }
function mpWanted() { return MP_ENABLED && mpPref() && !(saveData() && !mpSession()); }
function mpUrl() {
  if (!MP_ENABLED) return '';
  try { const s = localStorage.getItem('world:mpUrl'); if (s && /^wss?:\/\/[^\s]+$/.test(s)) return s; } catch {}
  if (CFG.MP_URL && /^wss?:\/\/[^\s]+$/.test(CFG.MP_URL)) return CFG.MP_URL;
  try { const h = location.hostname; if (h === 'localhost' || h === '127.0.0.1') return 'ws://127.0.0.1:8788/ws'; } catch {}
  return '';
}
function setMpPref(on) {
  if (!MP_ENABLED) on = false;
  try { localStorage.setItem('world:mp', on ? '1' : '0'); } catch {}
  try { if (on) sessionStorage.setItem('world:mpSession', '1'); else sessionStorage.removeItem('world:mpSession'); } catch {}
  if (on) maybeStartMp(); else stopMp();
  renderMpChrome();
  const sh = sheetEl(); if (sh && !sh.hidden) renderSheet();
  refreshStartPlay();
}
function renderMpChrome() {
  if (!W?.root) return;
  const el = $('.wd-mp', W.root); if (!el) return;
  const wanted = mpWanted() && W.mode === 'pocket';
  if (!wanted) { el.hidden = true; return; }
  el.hidden = false;
  const st = !mpUrl() ? 'off' : (W.mp?.status?.()?.status || 'wait');
  const n = W.mp?.status?.()?.count || 0;
  const dot = $('.wd-mp-dot', el); if (dot) dot.dataset.st = st;
  el.dataset.st = st;
  const lbl = $('.wd-mp-lbl', el);
  if (lbl) lbl.textContent = st === 'on' ? (n <= 1 ? 'Just you' : n + ' here') : st === 'wait' ? 'Reconnecting' : 'Offline';
  el.title = st === 'on'
    ? (n <= 1 ? 'Connected — no other visitors right now. Tags show as roaming as #N (unverified).' : n + ' visitors in this room. Tags show as roaming as #N (unverified).')
    : st === 'wait' ? 'Reconnecting to multiplayer…'
    : 'Multiplayer is offline right now. The garden still works.';
}
function stopMp() {
  try { W?.mp?.detach?.(); } catch {}
  if (W) W.mp = null;
  renderMpChrome();
}
function maybeStartMp() {
  if (!MP_ENABLED) return;
  if (!W || W.failed) return;
  if (!mpWanted() || W.mode !== 'pocket' || !W.pid) { stopMp(); return; }
  renderMpChrome();
  const url = mpUrl();
  if (!url) {
    if (!W._mpOfflineTold) { W._mpOfflineTold = true; toast('Multiplayer is offline right now. The garden still works.'); }
    return;
  }
  const boot = () => {
    if (!W || !mpWanted() || W.mode !== 'pocket' || !W.mpMod) return;
    try { W.mp?.detach?.(); } catch {}
    W.mp = W.mpMod.attach({
      W, THREE, url,
      tagsEl: $('.wd-mp-tags', W.root),
      byId: (id) => W.app.byId().get(id),
      traitNames: () => W.app.traitNames(),
      burrowing, reduce, toast, openCard,
      hidden: document.hidden || !!W.paused,
      onStatus: () => renderMpChrome(),
    });
    renderMpChrome();
  };
  if (W.mpMod) { boot(); return; }
  if (W._mpLoading) return;
  W._mpLoading = import('./world-mp.js').then((mod) => {
    W.mpMod = mod; W._mpLoading = null; boot();
  }).catch((e) => { W._mpLoading = null; console.warn('Pocket World multiplayer failed to load', e); renderMpChrome(); });
}
function playChoiceHtml() {
  if (!MP_ENABLED) return '';
  const on = mpWanted(), offline = !mpUrl(), saver = saveData() && mpPref() && !mpSession();
  return `<div class="wd-play" role="radiogroup" aria-label="Play mode">
      <button type="button" class="wd-play-opt${on ? '' : ' on'}" data-play="single" aria-pressed="${on ? 'false' : 'true'}"><b>Single player</b><small>Just you · no extra network</small></button>
      <button type="button" class="wd-play-opt${on ? ' on' : ''}" data-play="mp" aria-pressed="${on ? 'true' : 'false'}"><b>Multiplayer</b><small>See others as #ID tags</small></button>
    </div>
    <p class="wd-mp-note">${saver ? 'A data-saver setting is on, so this starts in Single player. You can still pick Multiplayer. ' : ''}${on && offline ? 'Multiplayer is offline right now. The garden still works in single player. ' : ''}Tags show as “roaming as #N” and are not verified. No chat and no accounts.</p>`;
}
function bindPlayChoice(root) {
  if (!root) return;
  for (const b of root.querySelectorAll('[data-play]')) {
    b.addEventListener('click', (e) => { e.preventDefault(); setMpPref(b.dataset.play === 'mp'); });
  }
}
function refreshStartPlay() {
  const s = $('.wd-start', W?.root); if (!s || s.hidden) return;
  const play = s.querySelector('.wd-play'), note = s.querySelector('.wd-mp-note');
  if (!play) return;
  const wrap = document.createElement('div');
  wrap.innerHTML = playChoiceHtml();
  play.replaceWith(wrap.querySelector('.wd-play'));
  if (note) note.replaceWith(wrap.querySelector('.wd-mp-note'));
  bindPlayChoice(s);
}

let W = null; // the mounted world (null when closed)

// ---------------- public API ----------------
export function openWorld(app, params, hooks) {
  const root = $('#world3d'); if (!root) return;
  if (W && W.paused) pauseWorld(false);
  if (!W) mount(root, app, hooks);
  if (!W || W.failed) return;
  W.hooks = hooks; W.app = app;
  setPlayer(params);
}
export function pauseWorld(on) {
  if (!W || W.failed) return; W.paused = on;
  try { W.mp?.setHidden?.(on); } catch {}
  if (on) { cancelAnimationFrame(W.raf); W.raf = 0; W.keys.clear(); W.flyHold = 0; W.joy = null; W.pointers.clear(); joyUI(); findMenu(false); closeSheet(); hideSuggest(); closePops(); closePhotoPreview(); saveWalk(); AMB.sleep(); }
  else if (!W.raf) { W.last = performance.now(); W.raf = requestAnimationFrame(frame); if (AMB.on) AMB.wake(); }
}
export function syncWorld() { // called when live owners or states arrive, so plots match the chain
  if (!W || W.failed) return;
  const prev = W.liveSnap;
  const moved = relayout();
  if (W.meshes) { buildPockets(); drawMapBase(); refreshYou(); updateThirstGlow(); }
  if (moved) { W.plotKey = null; if (memorialWanted()) ensureMemorial(); }
  const next = snapLive();
  if (prev) noteLiveChanges(prev, next);
  W.liveSnap = next;
}
export function closeWorld() {
  if (!W) return;
  try { W.mp?.detach?.(); } catch {}
  W.mp = null;
  const w = W; W = null;
  cancelAnimationFrame(w.raf); clearInterval(w.timer); clearTimeout(w.helpT); clearTimeout(w.toastT); clearTimeout(w._memFadeT1); clearTimeout(w._memFadeT2); (w.liveT || []).forEach(clearTimeout); w.liveT = []; w.ac.abort(); saveWalk(w); AMB.muffle(false); AMB.muffled = null; AMB.sleep();
  if (w.pvUrl) { try { URL.revokeObjectURL(w.pvUrl); } catch {} w.pvUrl = null; }
  try { w.scene?.traverse((o) => { o.geometry?.dispose?.(); const m = o.material; (Array.isArray(m) ? m : m ? [m] : []).forEach((mm) => mm.dispose()); }); } catch {}
  w.tex.forEach((t) => t.dispose()); w.player?.dispose();
  if (w.renderer) { w.renderer.dispose(); w.renderer.forceContextLoss?.(); }
  w.root.innerHTML = ''; document.documentElement.classList.remove('wd-lock');
}

// ---------------- DOM ----------------
const ICON = {
  snd: '<svg viewBox="0 0 24 24"><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" fill="currentColor"/><path class="on" d="M15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a7.7 7.7 0 0 1 0 11" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><path class="off" d="m16 9.5 5 5m0-5-5 5" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  share: '<svg viewBox="0 0 24 24"><path d="M12 15V4M7.5 8.5 12 4l4.5 4.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/><path d="M5 12.5V19a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  cam: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  close: '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>',
  photo: '<svg viewBox="0 0 24 24"><rect x="3" y="6.5" width="18" height="13" rx="2.2" fill="none" stroke="currentColor" stroke-width="2"/><circle cx="12" cy="13" r="3.2" fill="none" stroke="currentColor" stroke-width="2"/><path d="M8 6.5 9.2 4.5h5.6L16 6.5" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  find: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="5.5" fill="none" stroke="currentColor" stroke-width="2"/><path d="m15.5 15.5 5 5" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
  gear: '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="3" fill="none" stroke="currentColor" stroke-width="2"/><path d="M12 3.5v2.2M12 18.3V20.5M3.5 12h2.2M18.3 12h2.2M5.8 5.8l1.6 1.6M16.6 16.6l1.6 1.6M18.2 5.8l-1.6 1.6M7.4 16.6l-1.6 1.6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
};
function skeleton(root) {
  root.innerHTML = `<canvas class="wd-cv" aria-label="Pocket World 3D garden. Use WASD or arrow keys to move, drag to look around."></canvas>
  <div class="wd-labels"></div>
  <div class="wd-mp-tags"></div>
  <header class="wd-top">
    <button class="wd-ic wd-back" aria-label="Back to Pocket Viewer">${ICON.back}</button>
    <button type="button" class="wd-title" aria-label="Sky follows your local time. Tap to change day or night">
      <b>Pocket World</b><small class="wd-clock"></small>
    </button>
    <form class="wd-go" role="search"><input type="text" autocomplete="off" spellcheck="false" maxlength="42" placeholder="Go to #" aria-label="Go to a Pocket number or wallet"><button type="submit">Go</button></form>
    <button class="wd-ic wd-snd" aria-label="Turn sound on" aria-pressed="false">${ICON.snd}</button>
    <button class="wd-ic wd-share" aria-label="Copy a link to this view">${ICON.share}</button>
  </header>
  <div class="wd-side"><div class="wd-you" hidden></div><div class="wd-plot" hidden></div><div class="wd-mp" hidden role="status" aria-live="polite"><i class="wd-mp-dot" data-st="off"></i><span class="wd-mp-lbl">Offline</span></div></div>
  <div class="wd-map-wrap">
    <div class="wd-tools">
      <button class="wd-ic wd-photo" type="button" aria-label="Save a photo of this view">${ICON.photo}</button>
      <button class="wd-ic wd-find" type="button" aria-label="Find a place" aria-expanded="false">${ICON.find}</button>
      <button class="wd-ic wd-gear" type="button" aria-label="Settings and controls" aria-expanded="false" aria-controls="wd-sheet">${ICON.gear}</button>
    </div>
    <div class="wd-find-menu" hidden role="menu" aria-label="Find a Pocket"></div>
    <canvas class="wd-map" width="160" height="160" aria-label="Mini-map. Tap to jump there."></canvas>
    <p class="wd-legend" aria-hidden="true"><span><i class="you"></i>You</span><span><i class="home"></i>Home</span><span><i class="pond"></i>Pond</span><span class="wd-mem-leg" hidden><i class="mem"></i>Memorial</span></p>
    <small class="wd-map-hint">Tap to jump<span class="wd-map-hint-more"> · scroll to zoom</span></small>
  </div>
  <div class="wd-sit" hidden><button type="button" class="wd-mini" data-sit>Sit on the bench</button></div>
  <div class="wd-mem-btn" hidden><button type="button" class="wd-mini" data-mem="open">Read the plaque</button><button type="button" class="wd-mini" data-mem="leave" hidden>Leave the memorial</button></div>
  <div class="wd-mem-fade" hidden aria-hidden="true"></div>
  <div class="wd-mem" hidden role="dialog" aria-labelledby="wd-mem-title">
    <button class="wd-x" type="button" data-mem="close" aria-label="Close">${ICON.close}</button>
    <h2 id="wd-mem-title">Warren Buffett · 1930–2026</h2>
    <p>A quiet tribute from visitors to this garden. This memorial is from the community. It is not official, and it is not affiliated with Warren Buffett, his family, Berkshire Hathaway, or Pocket Pad.</p>
    <p class="cred">Portrait: U.S. International Trade Administration, 2015. Public domain (U.S. government work).</p>
  </div>
  <div class="wd-joy" aria-hidden="true"><i></i></div>
  <div class="wd-fly" hidden><button type="button" data-fly="1" aria-label="Fly higher">▲</button><button type="button" data-fly="-1" aria-label="Fly lower">▼</button></div>
  <p class="wd-help"></p>
  <div class="wd-suggest" id="wd-suggest" hidden role="listbox" aria-label="Pocket suggestions"></div>
  <div class="wd-sheet" id="wd-sheet" hidden role="dialog" aria-modal="true" aria-labelledby="wd-sheet-title"></div>
  <div class="wd-card" role="dialog" aria-label="Pocket details" hidden></div>
  <div class="wd-boot" hidden><div class="wd-boot-card"><p class="wd-eye">Pocket World</p><p class="wd-boot-msg">Planting the garden…</p><div class="wd-boot-bar" hidden><i></i></div></div></div>
  <div class="wd-load" hidden><i></i><span>Loading plants…</span></div>
  <div class="wd-start" hidden></div>
  <div class="wd-toast" role="status" aria-live="polite" aria-atomic="true" hidden></div>
  <div class="wd-pop wd-thirst" hidden role="dialog" aria-labelledby="wd-thirst-title">
    <button class="wd-x" type="button" data-pop="close" aria-label="Close thirsty list">×</button>
    <h2 id="wd-thirst-title">Thirsty plants</h2>
    <p class="wd-pop-sub">Sorted by who needs water soonest, from live garden data.</p>
    <div class="wd-pop-list" role="list"></div>
  </div>
  <div class="wd-over" hidden role="dialog" aria-modal="true" aria-labelledby="wd-over-title">
    <header class="wd-over-top">
      <div>
        <p class="wd-eye">All 2,500 plots</p>
        <h2 id="wd-over-title">Garden overview</h2>
      </div>
      <button class="wd-x" type="button" data-over="close" aria-label="Close garden overview">×</button>
    </header>
    <div class="wd-over-filters" role="toolbar" aria-label="Filter the garden"></div>
    <canvas class="wd-over-cv" width="720" height="720" aria-label="Map of every Pocket plot. Tap a plot to go there."></canvas>
    <p class="wd-over-hint">Tap a Pocket to jump there. Your plot is outlined in gold when you have picked one.</p>
  </div>
  <div class="wd-intro" hidden>
    <div class="wd-intro-card">
      <p class="wd-intro-eye">A garden of 2,500 Pockets</p>
      <h1>Pocket World</h1>
      <p class="wd-intro-sub"></p>
      <p class="wd-intro-skip">Tap or press any key to skip</p>
    </div>
  </div>
  <div class="wd-tour-cap" hidden role="status"></div>
  <div class="wd-fail" hidden></div>`;
}
function atlasHit(p) {
  if (!p) return null;
  const order = p.seg === 'reveal' ? ['reveal', 'plant', 'seed'] : p.seg === 'plant' ? ['plant', 'seed'] : ['seed', 'plant'];
  const A = W.app?.atlas?.();
  for (const s of order) {
    const at = W.atl?.[s], sg = at?.sg || A?.segments?.[s];
    const cell = sg?.cells?.[p.i];
    const texReady = !!(at && (texOk(at.d, null) || texOk(at.n, null) || at.fallback));
    if (at && !texReady) continue; // still loading or failed — try a lower stage so plots are not left bare
    if (at?.fallback) return { seg: s, at, sg: sg || { w: 64, h: 64 }, cell: cell && cell[2] > 0 ? cell : [0, 0, 32, 40] };
    if (!cell || !(cell[2] > 0) || !(cell[3] > 0)) continue;
    return { seg: s, at, sg, cell };
  }
  return null;
}
function thumbHTML(p, px = 2) {
  const hit = atlasHit(p);
  if (!hit) return `<span class="wd-th miss s-${esc(p.seg)}"></span>`;
  const { cell: c, sg } = hit, A = W.app.atlas();
  const [x, y, w, h] = c.map(Number), night = W.night && c[5];
  const url = `/atlas/${night ? sg.night : sg.day}?v=${A?.v || 0}`;
  return `<span class="wd-th" style="width:${w * px}px;height:${h * px}px;background-image:url('${esc(encodeURI(url))}');background-size:${sg.w * px}px ${sg.h * px}px;background-position:${-x * px}px ${-y * px}px"></span>`;
}
function toast(msg, ms = 2600) {
  const t = $('.wd-toast', W?.root); if (!t) return;
  if (!t.hidden && t.textContent === msg) { clearTimeout(W.toastT); W.toastT = setTimeout(() => { t.hidden = true; t.textContent = ''; }, ms); return; }
  t.textContent = msg; t.hidden = false; clearTimeout(W.toastT); W.toastT = setTimeout(() => { t.hidden = true; t.textContent = ''; }, ms);
}
function boot(on, msg, pct) {
  const b = $('.wd-boot', W?.root); if (!b) return;
  W.root?.classList.toggle('wd-booting', !!on);
  const ck = $('.wd-clock', W.root); if (ck && on) ck.textContent = '';
  if (on && !b.dataset.ready) {
    b.innerHTML = '<div class="wd-boot-card"><p class="wd-eye">Pocket World</p><p class="wd-boot-msg">Planting the garden…</p><div class="wd-boot-bar" hidden><i></i></div></div>';
    b.dataset.ready = '1';
  }
  if (msg) { const p = $('.wd-boot-msg', b) || $('p', b); if (p) p.textContent = msg; }
  if (pct != null) {
    const bar = $('.wd-boot-bar', b);
    if (bar) {
      bar.hidden = false;
      const i = $('i', bar);
      if (i) i.style.width = `${Math.round(clamp(pct, 0, 1) * 100)}%`;
      bar.setAttribute('aria-valuenow', String(Math.round(clamp(pct, 0, 1) * 100)));
    }
  }
  b.hidden = !on;
}
function slimLoad(on, msg, pct) {
  const el = $('.wd-load', W?.root); if (!el) return;
  el.hidden = !on;
  let text = msg;
  if (text && pct != null && !/%/.test(text)) text = `${text} ${Math.round(clamp(pct, 0, 1) * 100)}%`;
  if (text) { const s = $('span', el); if (s) s.textContent = text; }
  const i = $('i', el);
  if (i && pct != null) i.style.width = `${Math.round(clamp(pct, 0, 1) * 72)}px`;
  el.setAttribute('role', 'status');
  el.setAttribute('aria-live', 'polite');
}
function qualityOf() {
  try { const v = localStorage.getItem('world:quality'); return v === 'low' || v === 'med' || v === 'high' || v === 'auto' ? v : 'auto'; } catch { return 'auto'; }
}
function applyQuality(q, announce) {
  if (!W) return;
  const v = (q === 'low' || q === 'med' || q === 'high' || q === 'auto') ? q : 'auto';
  W.quality = v;
  try { localStorage.setItem('world:quality', v); } catch {}
  W.slow = 0; W.fast = 0;
  W._pretty = v === 'high';
  const maxPR = W.maxPR || Math.min(2, devicePixelRatio || 1);
  if (v === 'low') { W.lowFx = true; W.pr = 1; }
  else if (v === 'med') { W.lowFx = false; W.pr = Math.min(1.25, maxPR); }
  else if (v === 'high') { W.lowFx = false; W.pr = maxPR; }
  else { W._pretty = false; }
  const applyPR = () => {
    if (!W.renderer) return true;
    try { W.renderer.setPixelRatio(W.pr); resize(); return true; } catch { return false; }
  };
  let ok = true;
  if (v === 'auto') {
    if (W.renderer) ok = applyPR();
  } else ok = applyPR();
  if (!ok) {
    W.quality = 'low'; W.pr = 1; W._pretty = false; W.lowFx = true;
    try { localStorage.setItem('world:quality', 'low'); } catch {}
    try { W.renderer && W.renderer.setPixelRatio(1); resize(); } catch {}
    toast('Switched to Low quality — this device was running out of graphics memory');
  } else if (announce) toast(v === 'auto' ? 'Quality: Auto (adjusts to keep the garden smooth)' : v === 'low' ? 'Quality: Low (smoother on phones)' : v === 'med' ? 'Quality: Medium' : 'Quality: High (sharper, uses more battery)');
  $('.wd-gear', W.root)?.classList.toggle('on', W.quality !== 'auto');
  renderSheet(W.quality);
}
function recentIds() {
  try {
    const raw = JSON.parse(localStorage.getItem('world:recent') || '[]');
    const by = W?.app?.byId?.();
    const seen = new Set(), out = [];
    for (const v of Array.isArray(raw) ? raw : []) {
      const n = typeof v === 'number' ? v : Number(String(v).trim());
      if (!Number.isInteger(n) || n < 1 || n > SUPPLY || seen.has(n)) continue;
      if (by && !by.has(n)) continue;
      seen.add(n); out.push(n);
      if (out.length >= 8) break;
    }
    return out;
  } catch { return []; }
}
function rememberRecent(id) {
  rememberPocket(id);
  if (!Number.isInteger(id) || id < 1 || id > SUPPLY) return;
  try { localStorage.setItem('world:recent', JSON.stringify([id, ...recentIds().filter((n) => n !== id)].slice(0, 8))); } catch {}
}
function pruneSavedIds() {
  const rec = recentIds(), last = lastPocket();
  try { localStorage.setItem('world:recent', JSON.stringify(rec)); } catch {}
  if (!last) try { localStorage.removeItem('world:last'); } catch {}
  return { last, rec };
}
function viewQuery() {
  if (!W) return '';
  const at = `${W.pos.x.toFixed(2)},${W.pos.y.toFixed(2)}`;
  const look = `${W.yaw.toFixed(3)},${W.pitch.toFixed(3)},${W.dist.toFixed(2)}`;
  return `?at=${at}&look=${look}`;
}
function finiteView(n, lo, hi) {
  if (!Number.isFinite(n) || Math.abs(n) > 1e6) return null;
  return lo != null ? Math.max(lo, Math.min(hi, n)) : n;
}
function applyView(v) {
  if (!W || !v) return;
  const x = finiteView(v.x, -500, 500), z = finiteView(v.z, -500, 500);
  if (x != null && z != null) { W.sit = null; W.idle = 0; W.pos.set(x, z); W.vel.set(0, 0); collide(); }
  if (finiteView(v.yaw) != null) W.yaw = Math.atan2(Math.sin(v.yaw), Math.cos(v.yaw));
  if (finiteView(v.pitch) != null) W.pitch = clamp(v.pitch, burrowing() ? 0.16 : 0.16, burrowing() ? 0.92 : 1.25);
  if (finiteView(v.dist) != null) W.dist = clampZoom(v.dist);
  if (W.player?.style?.mode === 'float') W.hover = clearanceAt(W.pos.x, W.pos.y, 0);
  else if (isSeed() && burrowing() && pondDist() < POND_R + 1.2) W.depth = 0;
  snapCam(); applyUnderLook(); updatePlot(); sitUI();
}
function consumeViewHash() {
  const h = location.hash || '', q = h.indexOf('?');
  if (q < 0 || !/^#\/?world\b/i.test(h)) return;
  try { history.replaceState(null, '', location.pathname + location.search + h.slice(0, q)); } catch {}
}

function haptic(ms) { try { if (typeof navigator !== 'undefined' && navigator.vibrate && coarse()) navigator.vibrate(ms == null ? 12 : ms); } catch {} }
function skyHour() { return Number.isFinite(W?.hourOverride) ? W.hourOverride : clockHour(); }
function seasonOf(ms = Date.now()) {
  if (W && (W.seasonOverride === 'winter' || W.seasonOverride === 'spring' || W.seasonOverride === 'summer' || W.seasonOverride === 'autumn')) {
    const name = W.seasonOverride;
    return { name, label: name === 'winter' ? 'early winter' : name === 'spring' ? 'spring' : name === 'summer' ? 'high summer' : 'autumn', t: name === 'winter' ? 0 : name === 'spring' ? 0.25 : name === 'summer' ? 0.5 : 0.75 };
  }
  const d = new Date(ms), m = d.getMonth(), day = d.getDate();
  const name = (m === 11 || m < 2) ? 'winter' : m < 5 ? 'spring' : m < 8 ? 'summer' : 'autumn';
  const label = name === 'winter' ? (m === 11 || (m === 0 && day < 20) ? 'early winter' : m === 1 ? 'late winter' : 'midwinter')
    : name === 'spring' ? (m === 2 ? 'early spring' : m === 4 ? 'late spring' : 'spring')
    : name === 'summer' ? (m === 5 ? 'early summer' : m === 7 ? 'late summer' : 'high summer')
    : (m === 8 ? 'early autumn' : m === 10 ? 'late autumn' : 'autumn');
  return { name, label, t: (m + (day - 1) / 31) / 12 };
}
function seasonLabel() { return seasonOf().label; }
function seenIntro() { try { return localStorage.getItem('world:intro') === '1'; } catch { return true; } }
function rememberIntro() { try { localStorage.setItem('world:intro', '1'); } catch {} }
function posterOn() { try { const v = localStorage.getItem('world:poster'); return v !== '0'; } catch { return true; } }
function posterSize() { try { const v = localStorage.getItem('world:posterSize'); return v === 'story' || v === 'post' || v === 'view' ? v : 'view'; } catch { return 'view'; } }
function setPosterSize(v) { try { localStorage.setItem('world:posterSize', v === 'story' || v === 'post' ? v : 'view'); } catch {} }
function setPosterOn(on) { try { localStorage.setItem('world:poster', on ? '1' : '0'); } catch {} }
function nameOf(p, names) {
  if (!p) return '';
  if (p.seg === 'reveal') return p.s?.name || 'Spirit';
  return p.kind || attrOf(p, names || W.app?.traitNames?.() || [], 'Kind') || (p.seg === 'plant' ? 'Plant' : 'Seed');
}
function rarityOf(p) {
  if (!p || !W?.app) return '';
  const names = W.app.traitNames();
  return attrOf(p, names, 'Plant rarity') || attrOf(p, names, 'Spirit rank') || attrOf(p, names, 'Tier') || '';
}
const RARITY_COL = { Common: '#6e8a5c', Uncommon: '#3d8ec4', Rare: '#6a5ae0', Epic: '#b44ed0', Legendary: '#d4a21e', 'One of One': '#e8622e' };
function rarityClass(r) { return r === 'One of One' ? 'r-one' : r === 'Legendary' ? 'r-leg' : r === 'Epic' ? 'r-epic' : r === 'Rare' ? 'r-rare' : r === 'Uncommon' ? 'r-unc' : r ? 'r-com' : ''; }

function setCine(on, hint) {
  if (!W) return;
  W.cine = !!on;
  W.root?.classList.toggle('cine', !!on);
  W.root?.classList.toggle('cine-hint', !!(on && hint));
  if (on) { findMenu(false); hideSuggest(); const h = $('.wd-help', W.root); if (h) { h.classList.add('gone'); h.textContent = ''; } }
  else { W.root?.classList.remove('cine-hint'); const cap = $('.wd-tour-cap', W.root); if (cap && !W.tour) cap.hidden = true; }
}
function skipCineAll() {
  if (W?.intro) { finishIntro(true); return true; }
  if (W?.tour) { finishTour(true); return true; }
  if (W?.cine) { setCine(false); return true; }
  return false;
}

function startIntro() {
  if (!W || !W.motion || saveData() || seenIntro()) return false;
  rememberIntro();
  applyHeroCam();
  const p = W.pid && W.app?.byId()?.get(W.pid);
  const names = W.app?.traitNames?.() || [];
  const who = p ? `#${p.i}  ·  ${nameOf(p, names) || 'your Pocket'}` : 'The garden of every Pocket';
  W.intro = { t: 0, dur: 7.2, yaw0: W.yaw + 0.85, yaw1: W.yaw };
  W.flyIn = 0;
  const el = $('.wd-intro', W.root);
  if (el) {
    el.hidden = false; el.style.opacity = '1';
    const eye = $('.wd-intro-eye', el); if (eye) eye.textContent = 'A garden of 2,500 Pockets';
    const sub = $('.wd-intro-sub', el); if (sub) { sub.textContent = who; sub.style.opacity = '0'; }
  }
  W.root.classList.add('intro-on');
  setCine(true);
  haptic(16);
  return true;
}
function finishIntro(skipped) {
  if (!W?.intro) return;
  W.intro = null;
  if (!W.tour) setCine(false);
  W.root.classList.remove('intro-on');
  const el = $('.wd-intro', W.root);
  if (el) { el.hidden = true; el.style.opacity = ''; }
  applyHeroCam();
  if (W.motion) { W.flyIn = 0.7; W.distCur = W.dist; } else snapCam();
}

function tourStops() {
  const L = W.L, names = W.app.traitNames(), stops = [];
  stops.push({ x: L.pond.x, z: L.pond.z, pitch: 0.92, dist: 54, hold: 1.4, yaw: W.yaw, say: 'The garden of every Pocket' });
  const rank = { 'One of One': 5, Legendary: 4, Epic: 3, Rare: 2 };
  let best = null, bestR = 0, bestD = 1e9;
  for (const p of W.app.byId().values()) {
    const r = rank[rarityOf(p)] || 0; if (!r) continue;
    const q = L.pos.get(p.i); if (!q) continue;
    const d = Math.hypot(q.x - W.pos.x, q.z - W.pos.y);
    if (r > bestR || (r === bestR && d < bestD)) { best = { p, q }; bestR = r; bestD = d; }
  }
  if (best) {
    const who = nameOf(best.p, names) || (best.p.seg === 'reveal' ? 'Spirit' : 'Pocket');
    stops.push({ x: best.q.x, z: best.q.z + 0.8, pitch: 0.38, dist: 9.5, hold: 2.4, yaw: Math.atan2(best.q.x - (best.q.x), (best.q.z + 4) - best.q.z) || 0.4, say: `#${best.p.i}  ·  ${who}  ·  ${rarityOf(best.p)}` });
  }
  stops.push({ x: L.pond.x, z: L.pond.z + 3.2, pitch: 0.26, dist: 12, hold: 2.2, yaw: Math.PI, say: 'The pond at the heart of the garden' });
  const me = W.pid && W.app.byId().get(W.pid);
  const home = me?.o && L.plots.find((p) => p.owner === me.o.toLowerCase());
  if (home) stops.push({ x: home.x, z: home.z + home.d * 0.15, pitch: 0.55, dist: Math.min(22, 8 + home.n * 0.12), hold: 2.3, yaw: 0.15, say: home.n > 1 ? 'Your home plot' : 'Your Pocket’s plot' });
  stops.push({ x: W.pos.x, z: W.pos.y, pitch: W.size.w < W.size.h ? 0.52 : 0.42, dist: W.size.w < W.size.h ? 11 : 8.5, hold: 0.3, yaw: W.yaw, say: '', home: true });
  return stops;
}
function startTour() {
  if (!W || W.mode === 'form' || W.failed) { toast('Pick a Pocket first, then take the tour'); return; }
  if (W.intro) finishIntro(true);
  findMenu(false); closeSheet(); closeCard(); hideSuggest();
  const stops = tourStops();
  W.tour = { stops, i: 0, t: 0, from: { x: W.pos.x, z: W.pos.y, yaw: W.yaw, pitch: W.pitch, dist: W.dist } };
  W.flyIn = 0; W.sit = null; W.idle = 0;
  setCine(true);
  const cap = $('.wd-tour-cap', W.root);
  if (cap) { cap.hidden = false; cap.textContent = stops[0].say || 'Tour'; }
  haptic(18);
  toast('Tap or Esc to stop the tour', 2000);
}
function finishTour(skipped) {
  if (!W?.tour) return;
  W.tour = null;
  const cap = $('.wd-tour-cap', W.root); if (cap) cap.hidden = true;
  setCine(false);
  snapCam();
  if (skipped) { /* quiet end */ }
}
function tickTour(dt) {
  const T = W.tour; if (!T) return false;
  const st = T.stops[T.i]; if (!st) { finishTour(false); return false; }
  T.t += dt;
  const fly = 2.0, u = clamp(T.t / fly, 0, 1), e = u * u * (3 - 2 * u);
  const fx = T.from.x, fz = T.from.z;
  W.camT.set(lerp(fx, st.x, e), lerp(heightAt(fx, fz) + 1.4, heightAt(st.x, st.z) + 1.6, e), lerp(fz, st.z, e));
  W.yaw = lerp(T.from.yaw, st.yaw, e);
  W.pitch = lerp(T.from.pitch, st.pitch, e);
  W.dist = lerp(T.from.dist, st.dist, e);
  W.distCur = W.dist;
  placeCam(1);
  const cap = $('.wd-tour-cap', W.root);
  if (cap && st.say) { cap.hidden = false; cap.textContent = st.say; cap.style.opacity = u < 0.15 ? String(u / 0.15) : '1'; }
  if (T.t >= fly + st.hold) {
    T.i++; T.t = 0;
    T.from = { x: st.x, z: st.z, yaw: st.yaw, pitch: st.pitch, dist: st.dist };
    if (!T.stops[T.i]) finishTour(false);
  }
  return true;
}

function setRarity(on) {
  on = !!on; if (W.rarity === on) return;
  W.rarity = on;
  W.labKey = null;
  const wrap = W.root; wrap?.classList.toggle('rarity-on', W.rarity);
  toast(W.rarity ? 'Rarity colours on — Common to One of One' : 'Rarity colours off');
  updateLabels();
}

function walletIdsHere() {
  const G = W.grid, gx = Math.round(W.pos.x) - G.x0, gz = Math.round(W.pos.y) - G.z0;
  const v = gx >= 0 && gz >= 0 && gx < G.w && gz < G.h ? G.a[gz * G.w + gx] : 0;
  const plot = v > 0 ? W.L.plots[v - 1] : null;
  return plot && plot.n > 1 ? plot : null;
}
function showWalletList() {
  const plot = walletIdsHere();
  if (!plot) { toast('Walk onto a plot with more than one Pocket first'); return; }
  const menu = $('.wd-find-menu', W.root), btn = $('.wd-find', W.root);
  if (!menu) return;
  const names = W.app.traitNames(), by = W.app.byId();
  menu.innerHTML = '';
  const back = document.createElement('button'); back.type = 'button'; back.setAttribute('role', 'menuitem'); back.textContent = '← Back'; back.addEventListener('click', () => findMenu(true));
  menu.appendChild(back);
  const ids = plot.ids.slice().sort((a, b) => a - b);
  ids.forEach((id) => {
    const p = by.get(id); if (!p) return;
    const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'menuitem');
    const who = nameOf(p, names) || (p.seg === 'reveal' ? 'Spirit' : p.seg === 'plant' ? 'Plant' : 'Seed');
    const rar = rarityOf(p);
    b.textContent = `#${id} · ${who}${rar ? ' · ' + rar : ''}${id === W.pid ? ' · you' : ''}`;
    if (rar && RARITY_COL[rar]) b.style.borderLeft = '3px solid ' + RARITY_COL[rar];
    b.addEventListener('click', () => { findMenu(false); if (id === W.pid) toast('You are already this Pocket'); else if (W.mode === 'form') location.hash = `#/world/${id}`; else teleport(id); haptic(10); });
    menu.appendChild(b);
  });
  menu.hidden = false; btn?.setAttribute('aria-expanded', 'true');
}

function setMapZoom(z, cx, cz) {
  W.mapZoom = clamp(z, 1, 5);
  if (W.mapZoom <= 1.02) { W.mapZoom = 1; W.mapPanX = null; W.mapPanZ = null; }
  else { W.mapPanX = cx != null ? cx : (W.mapPanX ?? W.pos.x); W.mapPanZ = cz != null ? cz : (W.mapPanZ ?? W.pos.y); }
  drawMapBase(); drawMap();
}

function sheetEl() { return W?.root ? $('.wd-sheet', W.root) : null; }
function sheetIsOpen() { const sh = sheetEl(); return !!(sh && !sh.hidden); }
function setChromeInert(on) {
  if (!W?.root) return;
  for (const sel of ['.wd-top', '.wd-side', '.wd-map-wrap', '.wd-cv', '.wd-help', '.wd-card', '.wd-start', '.wd-fail', '.wd-boot', '.wd-joy', '.wd-fly', '.wd-sit', '.wd-labels', '.wd-find-menu']) {
    const n = $(sel, W.root); if (!n) continue;
    try { n.inert = !!on; } catch { if (on) n.setAttribute('inert', ''); else n.removeAttribute('inert'); }
  }
}
function trapTabIn(el, e) {
  if (!el || el.hidden || e.key !== 'Tab') return false;
  const nodes = [...el.querySelectorAll('button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])')].filter((n) => !n.disabled && n.getAttribute('aria-hidden') !== 'true');
  if (!nodes.length) { e.preventDefault(); return true; }
  const first = nodes[0], last = nodes[nodes.length - 1], inside = el.contains(document.activeElement);
  if (e.shiftKey && (!inside || document.activeElement === first)) { last.focus(); e.preventDefault(); }
  else if (!e.shiftKey && (!inside || document.activeElement === last)) { first.focus(); e.preventDefault(); }
  return true;
}
function trapSheetTab(e) { return trapTabIn(sheetEl(), e); }
function syncChromeInert() {
  if (!W?.root) return;
  const thirst = thirstPop();
  setChromeInert(sheetIsOpen() || !!$('.wd-pv', W.root) || !!W.overOn || (thirst && thirst.hidden === false));
}
function resetOverlays() {
  if (!W) return;
  if (W.intro) finishIntro(true);
  if (W.tour) finishTour(true);
  setCine(false);
  closePhotoPreview();
  closeOverview();
  closeThirst();
  closeSheet();
  findMenu(false);
  hideSuggest();
  closeCard();
}
function closeSheet(opts) {
  const sh = sheetEl(); if (!sh || sh.hidden) return;
  const wasInside = sh.contains(document.activeElement) || document.activeElement === sh;
  sh.hidden = true; sh.innerHTML = '';
  W.root.classList.remove('sheet-on');
  syncChromeInert();
  const g = $('.wd-gear', W.root);
  g?.setAttribute('aria-expanded', 'false');
  const formUp = $('.wd-start', W.root)?.hidden === false || $('.wd-fail', W.root)?.hidden === false;
  if (wasInside && !formUp && !opts?.silent) g?.focus?.({ preventScroll: true });
}
function renderSheet(focusQ) {
  const sh = sheetEl(); if (!sh || sh.hidden) return;
  const q = W.quality || qualityOf(), touch = coarse();
  const keep = focusQ || document.activeElement?.getAttribute?.('data-q');
  const opt = (id, label) => `<button type="button" class="wd-q${q === id ? ' on' : ''}" data-q="${id}" aria-pressed="${q === id}">${label}</button>`;
  sh.innerHTML = `<div class="wd-panel wd-sheet-panel"><button class="wd-x" type="button" data-sheet="close" aria-label="Close">${ICON.close}</button>
    <p class="wd-eye">Anytime</p><h2 id="wd-sheet-title">Controls &amp; quality</h2>
    <div class="wd-qlabel">Picture quality</div>
    <div class="wd-qrow" role="group" aria-label="Picture quality">${opt('auto','Auto')}${opt('low','Low')}${opt('med','Medium')}${opt('high','High')}</div>
    <dl class="wd-keys">${touch
      ? '<div><dt>Walk</dt><dd>Hold the stick in the corner</dd></div><div><dt>Look</dt><dd>Drag on the garden · pinch to zoom</dd></div><div><dt>Reset view</dt><dd>Double-tap the garden</dd></div><div><dt>Jump</dt><dd>Tap the mini-map (N is up)</dd></div><div><dt>Burrow / fly</dt><dd>Seeds: ▼ to dig, ▲ to surface. Spirits: ▲▼ to climb</dd></div><div><dt>Sit</dt><dd>Walk up to a bench by the pond</dd></div>'
      : '<div><dt>Walk</dt><dd>WASD or arrow keys · Shift to run</dd></div><div><dt>Look</dt><dd>Drag, or Q / E · scroll or + / − to zoom</dd></div><div><dt>Reset view</dt><dd>V, or double-click the garden</dd></div><div><dt>Jump</dt><dd>F or / then a Pocket number, or click the map (N is up)</dd></div><div><dt>Burrow / fly</dt><dd>Seeds: C or Z to dig, Space or R to surface. Spirits: Space / R up, C down</dd></div><div><dt>Sit</dt><dd>E at a bench by the pond</dd></div><div><dt>Photo</dt><dd>P, or the camera icon on the map</dd></div><div><dt>This sheet</dt><dd>? or H anytime · Esc to close</dd></div>'}</dl>
    <div class="wd-qlabel">Sky</div>
    <div class="wd-qrow" role="group" aria-label="Sky">
      <button type="button" class="wd-q${W.skyMode === 'auto' ? ' on' : ''}" data-act="sky-auto" aria-pressed="${W.skyMode === 'auto'}">By the clock</button>
      <button type="button" class="wd-q${W.skyMode === 'day' ? ' on' : ''}" data-act="sky-day" aria-pressed="${W.skyMode === 'day'}">Day</button>
      <button type="button" class="wd-q${W.skyMode === 'night' ? ' on' : ''}" data-act="sky-night" aria-pressed="${W.skyMode === 'night'}">Night</button>
    </div>
    <p class="wd-fine">The light follows the time of day where you are.</p>
    <div class="wd-qlabel">Weather</div>
    <div class="wd-qrow" role="group" aria-label="Weather">
      <button type="button" class="wd-q${W.wx !== 'rain' ? ' on' : ''}" data-act="wx-clear" aria-pressed="${W.wx !== 'rain'}">Clear</button>
      <button type="button" class="wd-q${W.wx === 'rain' ? ' on' : ''}" data-act="wx-rain" aria-pressed="${W.wx === 'rain'}">Rain</button>
    </div>
    ${MP_ENABLED ? `<div class="wd-qlabel">Play</div>
    <div class="wd-qrow" role="radiogroup" aria-label="Play mode">
      <button type="button" class="wd-q${mpWanted() ? '' : ' on'}" data-act="play-single" aria-pressed="${mpWanted() ? 'false' : 'true'}">Single player</button>
      <button type="button" class="wd-q${mpWanted() ? ' on' : ''}" data-act="play-mp" aria-pressed="${mpWanted() ? 'true' : 'false'}">Multiplayer</button>
    </div>
    <p class="wd-fine">${!mpUrl() && mpWanted() ? 'Multiplayer is offline right now — the garden still works. ' : ''}Single player stays on this device, with no extra network. Multiplayer shows other visitors as “roaming as #N” tags (unverified). No chat and no accounts.</p>` : ''}
    <div class="wd-qlabel">The garden</div>
    <div class="wd-qrow wd-acts" role="group" aria-label="Garden">
      <button type="button" class="wd-q" data-act="tour">Tour</button>
      <button type="button" class="wd-q" data-act="overview">Overview</button>
      <button type="button" class="wd-q" data-act="thirst">Thirsty plants</button>
      <button type="button" class="wd-q${W.cine ? ' on' : ''}" data-act="cine" aria-pressed="${!!W.cine}">Hide controls</button>
      <button type="button" class="wd-q${posterOn() ? ' on' : ''}" data-act="poster" aria-pressed="${posterOn()}">Photo frame</button>
    </div>
    <p class="wd-fine">Tap the title to change the sky. The light follows the time of day where you are. V or a double-tap resets the camera. T starts a tour, O opens the overview, I hides the controls, P takes a photo. Your last Pocket, sky, time, weather and quality stay on this device.</p>
  </div>`;
  if (keep) $(`.wd-q[data-q="${keep}"]`, sh)?.focus({ preventScroll: true });
}
function openSheet() {
  if (!W) return; if (W.intro) finishIntro(true); if (W.tour) finishTour(true); setCine(false); findMenu(false); hideSuggest(); closeThirst(); closeOverview(); closePhotoPreview();
  const sh = sheetEl(); if (!sh) return;
  sh.hidden = false; W.root.classList.add('sheet-on');
  $('.wd-gear', W.root)?.setAttribute('aria-expanded', 'true');
  renderSheet();
  setChromeInert(true);
  $('[data-sheet="close"]', sh)?.focus({ preventScroll: true });
}
function hideSuggest() {
  const el = $('.wd-suggest', W?.root);
  if (el) { el.hidden = true; el.innerHTML = ''; }
  const input = W?._suggestInput;
  if (input) { input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant'); }
}
function suggestItems(el) { return el ? [...el.querySelectorAll('[data-id]')] : []; }
function highlightSuggest(el, i) {
  const items = suggestItems(el); if (!items.length) return;
  const n = ((i % items.length) + items.length) % items.length;
  items.forEach((b, k) => { b.classList.toggle('on', k === n); b.setAttribute('aria-selected', k === n ? 'true' : 'false'); });
  items[n].scrollIntoView({ block: 'nearest' });
  if (W._suggestInput) W._suggestInput.setAttribute('aria-activedescendant', items[n].id);
}
function pickHighlightedSuggest() {
  const el = $('.wd-suggest', W?.root);
  if (!el || el.hidden) return false;
  const on = el.querySelector('[data-id].on') || el.querySelector('[data-id]');
  if (!on) return false;
  on.click();
  return true;
}
function bindSuggestKeys(input, formMode) {
  if (!input || input._wdSugKeys) return;
  input._wdSugKeys = true;
  input.setAttribute('role', 'combobox');
  input.setAttribute('aria-autocomplete', 'list');
  input.setAttribute('aria-controls', 'wd-suggest');
  input.setAttribute('aria-expanded', 'false');
  input.addEventListener('keydown', (e) => {
    const el = $('.wd-suggest', W.root);
    const open = el && !el.hidden && suggestItems(el).length;
    if (e.key === 'Escape') {
      if (open) { hideSuggest(); e.preventDefault(); e.stopPropagation(); }
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (!open) fillSuggest(input, formMode);
      const box = $('.wd-suggest', W.root);
      if (box && !box.hidden) {
        const items = suggestItems(box);
        const cur = items.findIndex((b) => b.classList.contains('on'));
        highlightSuggest(box, e.key === 'ArrowDown' ? cur + 1 : (cur < 0 ? items.length - 1 : cur - 1));
        e.preventDefault();
      }
      return;
    }
    if (e.key === 'Enter' && open && el.querySelector('[data-id].on')) {
      if (pickHighlightedSuggest()) { e.preventDefault(); e.stopPropagation(); }
    }
  });
}
function fillSuggest(input, formMode) {
  const el = $('.wd-suggest', W?.root); if (!el || !input) return;
  W._suggestInput = input;
  bindSuggestKeys(input, formMode);
  const raw = input.value.trim().replace(/^#/, '');
  const rec = recentIds();
  let ids = [];
  if (!raw && formMode) { hideSuggest(); return; }
  if (/^\d+$/.test(raw)) {
    const by = W.app.byId();
    if (raw.length < 5) {
      const exact = Number(raw);
      if (by.has(exact)) ids.push(exact);
      for (let n = 1; n <= SUPPLY && ids.length < 6; n++) if (String(n).startsWith(raw) && n !== exact && by.has(n)) ids.push(n);
    }
  } else if (!raw) ids = rec.filter((id) => id !== W.pid).slice(0, 6);
  if (!ids.length) { hideSuggest(); return; }
  el.innerHTML = ids.map((id, i) => {
    const p = W.app.byId().get(id);
    const who = !p ? '' : p.seg === 'reveal' ? (p.s?.name || 'Spirit') : p.kind ? `${p.kind} ${p.seg === 'seed' ? 'seed' : 'plant'}` : (p.seg || '');
    const recency = rec.includes(id) ? ' · recent' : '';
    return `<button type="button" role="option" id="wd-sug-${i}" data-id="${id}" class="${i === 0 ? 'on' : ''}" aria-selected="${i === 0 ? 'true' : 'false'}">#${id}${who ? ' · ' + who : ''}${recency}</button>`;
  }).join('');
  el.querySelectorAll('[data-id]').forEach((b) => b.addEventListener('mousedown', (e) => e.preventDefault()));
  el.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  const first = el.querySelector('[data-id].on');
  if (first) input.setAttribute('aria-activedescendant', first.id);
  else input.removeAttribute('aria-activedescendant');
  try {
    const r = W.root.getBoundingClientRect(), b = input.getBoundingClientRect();
    el.style.left = Math.max(8, b.left - r.left) + 'px';
    el.style.right = 'auto';
    el.style.top = (b.bottom - r.top + 4) + 'px';
    el.style.width = Math.max(180, b.width) + 'px';
    el.style.maxWidth = Math.min(360, r.width - 16) + 'px';
  } catch {}
  el.onclick = (e) => {
    const b = e.target.closest('[data-id]'); if (!b) return;
    const id = Number(b.dataset.id); hideSuggest(); input.value = ''; input.blur();
    if (W.mode === 'form' || formMode) location.hash = `#/world/${id}`; else teleport(id);
  };
}

// ---------------- mount ----------------
function mount(root, app, hooks) {
  skeleton(root);
  const ac = new AbortController(), sig = { signal: ac.signal };
  W = { root, app, hooks, ac, tex: [], keys: new Set(), pointers: new Map(), joy: null, paused: false, failed: false, raf: 0, timer: 0,
    yaw: 0, pitch: 0.42, dist: 8, camT: new THREE.Vector3(), t: 0, last: performance.now(), frames: 0, fpsT: 0, fps: 0, slow: 0, fast: 0, slowTick: 0,
    player: null, pid: null, mode: 'form', vel: new THREE.Vector2(), pos: new THREE.Vector2(), hover: 0, hi: -1, hiUntil: 0, shake: 0, size: { w: 1, h: 1 },
    skyMode: (() => { try { const v = localStorage.getItem('world:sky'); return v === 'day' || v === 'night' ? v : 'auto'; } catch { return 'auto'; } })(), wx: (() => { try { return localStorage.getItem('world:wx') === 'rain' ? 'rain' : 'clear'; } catch { return 'clear'; } })(), quality: 'auto', night: false, motion: reduce() ? 0 : 1, liveLaid: false, lowFx: false, flyBias: 0, flyHold: 0, depth: 0, underOn: false, walked: 0, visited: new Set(), idle: 0, sit: null, bumps: [], trailLast: 0 };
  loadWalk(); wxBtn();
  const cv = $('.wd-cv', root);
  let renderer = null;
  try {
    const probe = document.createElement('canvas'); if (!(probe.getContext('webgl2') || probe.getContext('webgl'))) throw new Error('no webgl');
    renderer = new THREE.WebGLRenderer({ canvas: cv, antialias: (devicePixelRatio || 1) < 2, powerPreference: 'high-performance', alpha: false });
  } catch (e) { fail('This browser cannot run the 3D garden (it needs WebGL). You can still browse every Pocket in Pocket Viewer.'); return; }
  W.renderer = renderer;
  const lean = saveData();
  W.maxPR = Math.min(devicePixelRatio || 1, lean ? 1.25 : coarse() ? 1.5 : 2);
  W.pr = Math.min(W.maxPR, lean ? 1 : coarse() ? 1.15 : W.maxPR);
  applyQuality(qualityOf());
  renderer.setPixelRatio(W.pr);
  boot(true, 'Planting the garden…');
  cv.addEventListener('webglcontextlost', (e) => { e.preventDefault(); W.ctxLost = true; cancelAnimationFrame(W.raf); W.raf = 0; fail('The 3D view was paused because your browser ran low on graphics memory. You can try again.', true); }, sig);
  cv.addEventListener('webglcontextrestored', () => { if (W) location.reload(); }, sig);
  addEventListener('error', (e) => { if (W && !W.failed && (e.error || (e.filename && String(e.filename).includes('world.js')))) worldCaught(e.error || e.message); }, sig);
  const scene = W.scene = new THREE.Scene();
  W.camera = new THREE.PerspectiveCamera(52, 1, 0.15, 420);
  scene.fog = new THREE.Fog(0xcfeaff, 45, 150);
  W.hemi = new THREE.HemisphereLight(0xdff1ff, 0x6b8a4a, 1.25); scene.add(W.hemi);
  W.sun = new THREE.DirectionalLight(0xfff1d6, 1.9); W.sun.position.set(-40, 80, 30); scene.add(W.sun);
  W.common = { uTime: { value: 0 }, uMotion: { value: W.motion }, uLight: { value: 1 }, uNight: { value: 0 }, uHi: { value: -1 }, uHide: { value: -1 }, uUnder: { value: 0 }, uFog: { value: new THREE.Vector3(0.8, 0.9, 1) }, uFogNear: { value: 45 }, uFogFar: { value: 150 }, uBumpId: { value: new Float32Array(8) }, uBumpAge: { value: new Float32Array(8) }, uWind: { value: 1 }, uWindDir: { value: new THREE.Vector2(1, 0) } };
  W.cut = { value: new THREE.Vector4() }; W.cutR = { value: 0 };
  W.uSunDir = { value: new THREE.Vector3(-0.4, 0.8, 0.3).normalize() };
  W.uSunCol = { value: new THREE.Vector3(1, 0.95, 0.84) };
  W.uHemiSky = { value: new THREE.Vector3(0.87, 0.94, 1) };
  W.uHemiGnd = { value: new THREE.Vector3(0.42, 0.54, 0.29) };
  W.uSeason = { value: new THREE.Vector3(0.85, 0.88, 0.9) };
  AMB.on = AMB.want(); // remember the choice, but do not start audio until a tap on the speaker (browsers block it anyway)
  W.L = layout([...app.byId().values()]); W.ownerSig = ownerSig();
  const rp = app.ready?.();
  if (rp && typeof rp.then === 'function') {
    const slow = setTimeout(() => {
      if (!W || W.failed || W.liveLaid) return;
      toast('Still refreshing live owners — plots will update when they arrive', 4000);
    }, 10000);
    rp.then(() => { clearTimeout(slow); if (W && !W.failed) { W.liveOk = true; const r = $('.wd-retry', W.root); if (r) r.hidden = true; syncWorld(); } }).catch(() => { clearTimeout(slow); if (W && !W.failed) { W.liveOk = false; toast('Could not refresh live owners. The garden still uses the latest snapshot.'); showLiveRetry(); } });
  }
  boot(true, 'Laying the plots…', 0.16);
  buildStatic();
  if (memorialWanted()) ensureMemorial();
  syncMemLegend();
  bindUI(sig);
  resize(); addEventListener('resize', resize, sig); visualViewport?.addEventListener('resize', resize, sig);
  // iOS: the new size is not always laid out when orientationchange/resize fires, so measure again a moment later
  addEventListener('orientationchange', () => { setTimeout(resize, 120); setTimeout(resize, 450); }, sig);
  // iOS Safari only lets audio start inside a real tap; resume a saved "sound on" choice on the first touch anywhere in World
  const unlock = () => { if (W && AMB.on && !W.paused && (!AMB.ctx || AMB.ctx.state !== 'running')) AMB.wake(); };
  root.addEventListener('touchend', unlock, { ...sig, passive: true }); root.addEventListener('pointerdown', unlock, { ...sig, passive: true }); root.addEventListener('keydown', unlock, sig);
  // no page pinch-zoom / rubber-band while you play (iOS ignores user-scalable=no)
  root.addEventListener('gesturestart', (e) => e.preventDefault(), sig);
  document.documentElement.classList.add('wd-lock');
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener?.('change', () => { W.motion = reduce() ? 0 : 1; W.common.uMotion.value = W.motion; }, sig);
  updateSky(true);
  boot(true, 'Hanging the portraits…', 0.32);
  // Seed portraits first so the garden is walkable; plants and spirits stream in after.
  (async () => {
    try {
      const A = await waitAtlasMeta();
      if (!W || W.root !== root) return;
      if (A) preloadAtlasFiles(A);
      boot(true, 'Hanging the portraits…', 0.42);
      if (A) await loadAtlasSeg('seed', false);
      if (!W || W.root !== root) return;
      buildPockets(); drawMapBase();
      if (W.pid != null) { makePlayer(W.app.byId().get(W.pid)); refreshYou(); }
      boot(false);
      slimLoad(true, 'Loading plants… 60%', 0.6);
      if (A) await Promise.all(['plant', 'reveal'].map((s) => loadAtlasSeg(s, false)));
      if (!W || W.root !== root) return;
      slimLoad(true, 'Loading plants… 90%', 0.9);
      buildPockets(); drawMapBase();
      remakePlayerIfNeeded();
      slimLoad(false);
      if (W.atl?.plant?.fallback || W.atl?.reveal?.fallback) {
        toast('Some portraits could not be loaded, so a simple stand-in is shown. You can still roam.');
      }
      ensureNightAtlases();
      // world-sw.js is not shipped with this launch.
    } catch {
      if (W && W.root === root) { boot(false); slimLoad(false); toast('Some portraits could not be loaded. You can still roam.'); }
    }
  })();
  Promise.resolve(app.ready?.()).then(() => { if (W && W.root === root) { W.liveOk = true; syncWorld(); } }).catch(() => { if (W && W.root === root) { W.liveOk = false; showLiveRetry(); } });
  W.timer = setInterval(() => { if (!W || W.paused || W.failed || document.hidden) return; updateSky(); syncWorld(); }, CFG.POLL_MS);
  W.raf = requestAnimationFrame(frame);
}
function fail(msg, reload) {
  try { closeSheet({ silent: true }); hideSuggest(); } catch {}
  const f = $('.wd-fail', W?.root || document); if (W) W.failed = true;
  if (!f) return;
  f.innerHTML = `<div class="wd-panel wd-fail-panel"><img class="wd-fail-hero" src="/og-world.png" alt="" width="1200" height="630"><h2>Pocket World</h2><p class="wd-sub"></p><div class="wd-row">${reload ? '<button class="wd-btn" data-reload>Try again</button>' : ''}<a class="wd-btn alt" href="#/soil">Back to Pocket Viewer</a></div></div>`;
  $('p', f).textContent = msg || 'This browser cannot run the 3D garden. You can still browse every Pocket in Pocket Viewer.';
  f.hidden = false;
  $('[data-reload]', f)?.addEventListener('click', () => location.reload());
  $('.wd-back', W?.root)?.addEventListener('click', () => W?.hooks?.close?.(), { once: true });
  if (W) { cancelAnimationFrame(W.raf); W.raf = 0; clearInterval(W.timer); } AMB.sleep();
}
function worldCaught(err) {
  if (!W || W.failed) return;
  try { console.warn('Pocket World', err); } catch {}
  fail('Something went wrong in the garden. You can try again, or go back to Pocket Viewer.', true);
}

// ---------------- textures ----------------
function loadTex(url) { return new Promise((ok) => { new THREE.TextureLoader().load(url, (t) => { t.magFilter = THREE.NearestFilter; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false; W?.tex.push(t); ok(t); }, undefined, () => ok(null)); }); }
function atlasFileUrl(file, v) {
  // Prod ships PNG atlases only (no WebP), so request PNG and skip a 404 round-trip.
  const name = String(file || '').replace(/\.webp$/i, '.png');
  return `/atlas/${name}?v=${v || 0}`;
}
function texSize(t) {
  const img = t?.image;
  return { w: img?.naturalWidth || img?.videoWidth || img?.width || 0, h: img?.naturalHeight || img?.videoHeight || img?.height || 0 };
}
function texOk(t, sg) {
  if (!t) return false;
  const { w, h } = texSize(t);
  if (!(w > 0) || !(h > 0)) return false;
  if (sg && sg.w > 0 && sg.h > 0 && (w !== sg.w || h !== sg.h)) return false;
  return true;
}
async function loadOneTex(file, v, sg) {
  const drop = (t) => { if (!t) return; try { t.dispose(); } catch {} };
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 280 * attempt));
    const png = await loadTex(atlasFileUrl(file, v));
    if (texOk(png, sg) || (png && texOk(png, null) && !sg)) return png;
    drop(png);
  }
  return null;
}
function stageFallbackTex(s) {
  const c = document.createElement('canvas'); c.width = c.height = 64;
  const g = c.getContext('2d');
  g.clearRect(0, 0, 64, 64);
  g.fillStyle = '#6b4a2b';
  g.beginPath(); g.moveTo(16, 52); g.lineTo(20, 38); g.lineTo(44, 38); g.lineTo(48, 52); g.closePath(); g.fill();
  g.fillStyle = s === 'reveal' ? '#c9b6e8' : '#5a8f3a';
  g.beginPath(); g.ellipse(32, 26, 13, 16, 0, 0, Math.PI * 2); g.fill();
  const t = new THREE.CanvasTexture(c);
  t.magFilter = THREE.NearestFilter; t.minFilter = THREE.LinearFilter; t.generateMipmaps = false;
  t.needsUpdate = true; if (W) W.tex.push(t);
  return t;
}
function preloadAtlasFiles(A) {
  if (!A?.segments || typeof document === 'undefined') return;
  for (const s of ['seed', 'plant', 'reveal']) {
    const f = A.segments[s]?.day; if (!f) continue;
    const href = atlasFileUrl(f, A.v);
    if ([...document.querySelectorAll("link[rel=preload]")].some((n) => n.getAttribute("href") === href)) continue;
    const l = document.createElement('link');
    l.rel = 'preload'; l.as = 'image'; l.href = href;
    document.head.appendChild(l);
  }
}
async function waitAtlasMeta() {
  let A = W.app.atlas();
  for (let i = 0; i < 8 && !A?.segments; i++) { await new Promise((r) => setTimeout(r, 200)); if (!W) return null; A = W.app.atlas(); }
  return A?.segments ? A : null;
}
async function loadAtlasSeg(s, night) {
  const A = W.app?.atlas?.(); const sg = A?.segments?.[s]; if (!sg) return null;
  W.atl = W.atl || {};
  const rec = W.atl[s] || (W.atl[s] = { sg, d: null, n: null });
  rec.sg = sg;
  if (night) {
    if (rec.n && rec.n !== rec.d) return rec;
    const n = await loadOneTex(sg.night, A.v, sg);
    if (n) rec.n = n;
  } else {
    if (rec.d) return rec;
    const d = await loadOneTex(sg.day, A.v, sg);
    if (d) { rec.d = d; rec.fallback = false; if (!rec.n) rec.n = d; }
    else { rec.d = stageFallbackTex(s); rec.n = rec.n || rec.d; rec.fallback = true; }
  }
  const mat = W.meshes?.[s]?.material;
  if (mat?.uniforms) {
    if (mat.uniforms.uDay) mat.uniforms.uDay.value = rec.d || null;
    if (mat.uniforms.uNightTex) mat.uniforms.uNightTex.value = rec.n || rec.d || null;
  }
  remakePlayerIfNeeded();
  try { refreshMemSpirits(); } catch {}
  return rec;
}
function remakePlayerIfNeeded() {
  // The first makePlayer runs after the seed atlas only, so a plant or spirit
  // used to stay as the white 3D stand-in until a day/night swap remade it.
  if (!W?.player?.p || W.pid == null) return;
  const p = W.app?.byId?.()?.get(W.pid) || W.player.p;
  const hit = atlasHit(p);
  const ready = !!(hit && (texOk(hit.at?.n, hit.sg) || texOk(hit.at?.d, hit.sg)));
  const hasMap = !!W.player.mesh?.material?.map;
  if (ready && !hasMap) { makePlayer(p); refreshYou(); }
}
function ensureNightAtlases() {
  if (W._nightAtls || !W) return;
  const dark = !!(W.night || (W.skyDay != null && W.skyDay < 0.5) || (W.skyDusk || 0) > 0.35);
  if (!dark) return;
  W._nightAtls = true;
  Promise.all(['seed', 'plant', 'reveal'].map((s) => loadAtlasSeg(s, true))).catch(() => { if (W) W._nightAtls = false; });
}
async function loadAtlases() {
  // Kept for older callers: day portraits only. Night waits until dusk.
  const A = await waitAtlasMeta(); if (!A) return;
  await loadAtlasSeg('seed', false);
  await Promise.all(['plant', 'reveal'].map((s) => loadAtlasSeg(s, false)));
}
function radialTex(inner, outer) {
  const c = document.createElement('canvas'); c.width = c.height = 128; const g = c.getContext('2d');
  const gr = g.createRadialGradient(64, 64, 2, 64, 64, 64);
  gr.addColorStop(0, inner); gr.addColorStop(0.38, inner); gr.addColorStop(1, outer);
  g.fillStyle = gr; g.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c); t.needsUpdate = true; W.tex.push(t); return t;
}

// ---------------- geometry helpers ----------------
function merge(parts) { // [{g, c:hex, m:Matrix4}] -> one flat-shaded, vertex-coloured geometry
  const pos = [], nor = [], col = [], c = new THREE.Color();
  for (const { g, c: hex, m } of parts) {
    const n = g.index ? g.toNonIndexed() : g.clone();
    if (m) n.applyMatrix4(m);
    c.set(hex);
    const p = n.attributes.position.array;
    for (let i = 0; i + 8 < p.length; i += 9) {
      const ax = p[i], ay = p[i + 1], az = p[i + 2];
      const bx = p[i + 3], by = p[i + 4], bz = p[i + 5];
      const cx = p[i + 6], cy = p[i + 7], cz = p[i + 8];
      let nx = (by - ay) * (cz - az) - (bz - az) * (cy - ay);
      let ny = (bz - az) * (cx - ax) - (bx - ax) * (cz - az);
      let nz = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      const len = Math.hypot(nx, ny, nz) || 1;
      nx /= len; ny /= len; nz /= len;
      for (let k = 0; k < 3; k++) {
        pos.push(p[i + k * 3], p[i + k * 3 + 1], p[i + k * 3 + 2]);
        nor.push(nx, ny, nz);
        col.push(c.r, c.g, c.b);
      }
    }
    n.dispose(); g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  return out;
}
const M4 = (x = 0, y = 0, z = 0) => new THREE.Matrix4().makeTranslation(x, y, z);
const lam = (o = {}) => new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, ...o });
// Soft dither when a sprite is inside the camera's near range, so it never pops or clips the lens.
function withProx(mat) {
  if (!mat) return mat;
  const u = { value: 1 };
  mat.userData.uProx = u;
  mat.transparent = true;
  mat.premultipliedAlpha = true;
  if (mat.alphaTest > 0.15) mat.alphaTest = 0.08;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader) => {
    prev?.(shader);
    shader.uniforms.uProx = u;
    // Smooth alpha, not a sparkly hash dither. Run before alphatest so a faded sprite can go translucent.
    const body = `float proxA = smoothstep(0.02, 1.0, uProx);
  proxA *= proxA;
  gl_FragColor.rgb *= proxA;
  gl_FragColor.a *= proxA;
  if (gl_FragColor.a < 0.03) discard;
`;
    if (shader.fragmentShader.includes('#include <alphatest_fragment>')) {
      shader.fragmentShader = 'uniform float uProx;\n' + shader.fragmentShader.replace(
        '#include <alphatest_fragment>',
        body + '#include <alphatest_fragment>'
      );
    } else {
      shader.fragmentShader = 'uniform float uProx;\n' + shader.fragmentShader.replace(
        '#include <dithering_fragment>',
        body + '#include <dithering_fragment>'
      );
    }
  };
  const key = mat.customProgramCacheKey?.() || '';
  mat.customProgramCacheKey = () => key + '|proxA';
  return mat;
}
function setProx(mat, v) {
  if (mat?.userData?.uProx) mat.userData.uProx.value = clamp(v, 0, 1);
}
function fadeLocalNearCam() {
  const pl = W.player; if (!pl?.mesh) return;
  const c = W.camera.position;
  const y = (pl.body?.position.y || 0) + (pl.h || 1) * 0.4;
  const d = Math.hypot(c.x - W.pos.x, c.y - y, c.z - W.pos.y);
  // Your own Pocket never uses the close-camera fade — that path made seeds vanish
  // into the soil or left only a shadow. The visitor can still fades so it cannot clip the lens.
  const mine = !!pl.p;
  const a = mine ? 1 : (d >= 3.15 ? 1 : d <= 0.95 ? 0 : smooth(0.95, 3.15, d));
  setProx(pl.mesh.material, a);
  if (pl.glow) pl.glow.material.opacity = (pl.glow.userData.baseOp ?? (pl.glow.userData.baseOp = pl.glow.material.opacity || 0.4)) * a;
  let onScreen = true, ndcH = 1;
  try {
    const y0 = (pl.body?.position.y || 0);
    const bot = new THREE.Vector3(W.pos.x, y0 + 0.05, W.pos.y);
    const mid = new THREE.Vector3(W.pos.x, y0 + (pl.h || 1) * 0.45, W.pos.y);
    const top = new THREE.Vector3(W.pos.x, y0 + (pl.h || 1) * 0.85, W.pos.y);
    mid.project(W.camera); bot.project(W.camera); top.project(W.camera);
    ndcH = Math.abs(top.y - bot.y);
    onScreen = mid.z < 1 && mid.x > -1.08 && mid.x < 1.08 && mid.y > -0.9 && mid.y < 1.08;
  } catch {}
  const dug = typeof burrowing === 'function' && burrowing();
  if (pl.sh) {
    const shA = a * a;
    const far = (W.distCur ?? W.dist ?? 0) >= 10;
    pl.sh.material.opacity = shA;
    pl.sh.visible = !dug && !!pl.p && !far && shA >= 0.08 && onScreen && ndcH > 0.06 && pl.root.visible !== false;
  }
  if (pl.youRing) {
    pl.youRing.visible = !dug && mine && pl.root.visible !== false;
    const pulse = 1 + Math.sin((W.t || 0) * 3.2) * 0.06;
    pl.youRing.scale.set(pulse, 1, pulse);
    const bot = (pl.body?.position.y || 0) - (pl.pivotC ? (pl.h || 1) / 2 : 0);
    pl.youRing.position.y = Math.max(0.12, bot + 0.04);
  }
  if (pl.billboard && pl.mesh && W.camera) {
    try {
      const dx = W.camera.position.x - W.pos.x, dz = W.camera.position.z - W.pos.y;
      const parentY = (pl.face?.rotation.y || 0) + (pl.body?.rotation.y || 0);
      pl.mesh.rotation.set(0, Math.atan2(dx, dz) - parentY, 0);
    } catch {}
  }
}
// One dirt skin for the underground lid, pond wall and lip, so they read as one volume — no hard colour crease at the join.
function dirtSkin() {
  return new THREE.ShaderMaterial({
    lights: false, toneMapped: false, side: THREE.DoubleSide, fog: false, depthWrite: true,
    uniforms: { uFog: W.common.uFog, uFogNear: W.common.uFogNear, uFogFar: W.common.uFogFar, uCol: { value: new THREE.Vector3(...raw(0x7a5a3c)) } },
    vertexShader: `varying vec3 vW; varying vec3 vN;
void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal); gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: `uniform vec3 uFog, uCol; uniform float uFogNear, uFogFar; varying vec3 vW, vN;
` + FOG_GLSL + `
void main(){
  float n = fract(sin(dot(vW.xz, vec2(12.9898, 78.233))) * 43758.5453);
  float n2 = fract(sin(dot(vW.xz * 3.15, vec2(39.346, 11.71))) * 21021.19);
  vec3 col = uCol * (0.90 + n * 0.18);
  col = mix(col, vec3(0.40, 0.26, 0.16), n2 * 0.20);
  float wrap = 0.98 + 0.02 * abs(vN.y);
  col *= wrap;
  float fogf = worldFog(length(vW - cameraPosition), uFogNear, uFogFar);
  gl_FragColor = vec4(mix(col, uFog, fogf), 1.0);
}`,
  });
}
// Punch a stadium-shaped hole between the camera and a burrowing seed so the cutaway is a clear trench, not a translucent dirt ceiling.
function withCut(mat) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader) => {
    prev?.(shader);
    shader.uniforms.uCut = W.cut; shader.uniforms.uCutR = W.cutR;
    shader.vertexShader = 'varying vec3 vCutW;\n' + shader.vertexShader.replace(
      '#include <project_vertex>',
      `#ifdef USE_INSTANCING
  vCutW = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
#else
  vCutW = (modelMatrix * vec4(transformed, 1.0)).xyz;
#endif
#include <project_vertex>`
    );
    shader.fragmentShader = 'uniform vec4 uCut; uniform float uCutR; varying vec3 vCutW;\n' + shader.fragmentShader.replace(
      '#include <dithering_fragment>',
      `if (uCutR > 0.05) {
    vec2 pa = vCutW.xz - uCut.xy, ba = uCut.zw - uCut.xy;
    float h = dot(ba, ba) > 1e-5 ? clamp(dot(pa, ba) / dot(ba, ba), 0., 1.) : 0.;
    float d = length(pa - ba * h);
    if (d < uCutR - 0.45) discard;
    else if (d < uCutR) gl_FragColor.a *= smoothstep(uCutR - 0.45, uCutR, d);
  }
#include <dithering_fragment>`
    );
  };
  const key = mat.customProgramCacheKey?.() || '';
  mat.customProgramCacheKey = () => key + '|cut';
  return mat;
}
function sway(mat, amp = 0.22) {
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader) => {
    prev?.(shader);
    shader.uniforms.uTime = W.common.uTime; shader.uniforms.uMotion = W.common.uMotion;
    shader.uniforms.uWind = W.common.uWind; shader.uniforms.uWindDir = W.common.uWindDir;
    shader.uniforms.uAmp = { value: amp };
    shader.vertexShader = 'uniform float uTime; uniform float uMotion; uniform float uWind, uAmp; uniform vec2 uWindDir;\n' + shader.vertexShader.replace(
      '#include <begin_vertex>',
      `vec3 transformed = vec3(position);
float h = max(position.y, 0.0);
#ifdef USE_INSTANCING
vec4 iw = instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
float ph = iw.x * 0.41 + iw.z * 0.33;
#else
float ph = 0.0;
#endif
float gust = uMotion * uWind;
transformed.x += (sin(uTime * 1.35 + ph) * uAmp + uWindDir.x * 0.55 * uAmp) * h * gust;
transformed.z += (cos(uTime * 1.05 + ph * 1.1) * uAmp * 0.55 + uWindDir.y * 0.55 * uAmp) * h * gust;`
    );
  };
  const key = mat.customProgramCacheKey?.() || '';
  mat.customProgramCacheKey = () => key + '|swayW' + amp;
  return mat;
}
function groundMat() {
  return new THREE.ShaderMaterial({
    lights: false, vertexColors: true, transparent: true, side: THREE.DoubleSide, toneMapped: false,
    uniforms: {
      uCut: W.cut, uCutR: W.cutR, uFog: W.common.uFog, uFogNear: W.common.uFogNear, uFogFar: W.common.uFogFar,
      uSunDir: W.uSunDir, uSunCol: W.uSunCol, uHemiSky: W.uHemiSky, uHemiGnd: W.uHemiGnd, uWet: { value: 0 },
    },
    vertexShader: `varying vec3 vCol, vW, vN;
void main(){
  vCol = color;
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz; vN = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * w;
}`,
    fragmentShader: `uniform vec4 uCut; uniform float uCutR, uFogNear, uFogFar;
uniform vec3 uFog, uSunDir, uSunCol, uHemiSky, uHemiGnd;
uniform float uWet;
varying vec3 vCol, vW, vN;
` + FOG_GLSL + `
void main(){
  float d = 99.0;
  if (uCutR > 0.05) {
    vec2 pa = vW.xz - uCut.xy, ba = uCut.zw - uCut.xy;
    float h = dot(ba, ba) > 1e-5 ? clamp(dot(pa, ba) / dot(ba, ba), 0., 1.) : 0.;
    d = length(pa - ba * h);
    if (d < uCutR - 0.45) discard;
  }
  vec3 col;
  if (!gl_FrontFacing) {
    float n = fract(vW.x * 0.19 + vW.z * 0.14);
    col = vec3(0.46, 0.30, 0.18) * (0.82 + n * 0.28);
  } else col = vCol;
  if (d < uCutR + 0.2) {
    float rim = 1.0 - smoothstep(uCutR - 0.45, uCutR + 0.2, d);
    col = mix(col, vec3(0.30, 0.17, 0.09), rim * 0.9);
  }
  vec3 N = gl_FrontFacing ? vN : -vN;
  float wrap = dot(N, normalize(uSunDir)) * 0.5 + 0.5;
  if (gl_FrontFacing) col = mix(col, col * 0.68 + vec3(0.04, 0.06, 0.07), uWet);
  float ao = clamp(0.72 + N.y * 0.28, 0.62, 1.0);
  vec3 lit = col * (uHemiGnd * (0.5 - N.y * 0.2) + uHemiSky * (N.y * 0.35 + 0.5) + uSunCol * wrap * 0.5) * ao;
  lit += uSunCol * pow(max(0.0, wrap * 2.0 - 1.0), 5.0) * uWet * 0.22;
  float dist = length(vW - cameraPosition);
  float fogf = worldFog(dist, uFogNear, uFogFar);
  fogf = clamp(fogf + (1.0 - fogf) * 0.14 * smoothstep(10.0, 48.0, length(vW.xz - cameraPosition.xz)) * (1.0 - smoothstep(0.15, 7.0, vW.y)), 0.0, 1.0);
  float a = d < uCutR ? smoothstep(uCutR - 0.45, uCutR, d) : 1.0;
  gl_FragColor = vec4(mix(lit, uFog, fogf), a);
}`,
  });
}
function instanced(geo, mat, list, fn, colored) {
  const m = new THREE.InstancedMesh(geo, mat, Math.max(1, list.length)); m.count = list.length; const o = new THREE.Object3D(), c = new THREE.Color(1, 1, 1);
  list.forEach((it, i) => { o.position.set(0, 0, 0); o.rotation.set(0, 0, 0); o.scale.set(1, 1, 1); c.setRGB(1, 1, 1); fn(it, o, c, i); o.updateMatrix(); m.setMatrixAt(i, o.matrix); if (colored) m.setColorAt(i, c); });
  m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true; m.frustumCulled = false; W.scene.add(m); return m;
}
function dropMesh(m, geo = true) { if (!m) return; W.scene.remove(m); if (geo) m.geometry?.dispose?.(); const mat = m.material; (Array.isArray(mat) ? mat : mat ? [mat] : []).forEach((x) => x.dispose?.()); }
function ownerSig() { let s = ''; for (const p of W.app.byId().values()) s += p.i.toString(36) + (p.o || '').slice(2, 10) + (p.seg ? p.seg[0] : ''); return s; }
function fillGrid() {
  const L = W.L, B = L.bounds, G = W.grid = { x0: Math.floor(B.minX), z0: Math.floor(B.minZ), w: Math.ceil(B.maxX - B.minX) + 1, h: Math.ceil(B.maxZ - B.minZ) + 1 };
  G.a = new Int16Array(G.w * G.h);
  const setG = (x, z, v) => { const gx = x - G.x0, gz = z - G.z0; if (gx >= 0 && gz >= 0 && gx < G.w && gz < G.h) G.a[gz * G.w + gx] = v; };
  L.plots.forEach((p, i) => { for (let x = Math.floor(p.x - p.w / 2); x <= Math.ceil(p.x + p.w / 2); x++) for (let z = Math.floor(p.z - p.d / 2); z <= Math.ceil(p.z + p.d / 2); z++) setG(x, z, i + 1); });
  for (let x = -POND_R - 1; x <= POND_R + 1; x++) for (let z = -POND_R - 1; z <= POND_R + 1; z++) if (x * x + z * z <= (POND_R + 1) ** 2) setG(Math.round(L.pond.x + x), Math.round(L.pond.z + z), -1);
}
function buildPlots() {
  dropMesh(W.plotEdge); dropMesh(W.plotSoil); dropMesh(W.plotSigns, false);
  if (W.signCols) for (const c of W.signCols) { const a = W.hashT.get(hkey(c.x, c.z)); if (a) { const i = a.indexOf(c); if (i >= 0) a.splice(i, 1); } const j = W.colliders.indexOf(c); if (j >= 0) W.colliders.splice(j, 1); }
  const L = W.L;
  W.plotEdge = instanced(new THREE.BoxGeometry(1, 1, 1), withCut(new THREE.MeshLambertMaterial({ color: 0xffffff })), L.plots, (p, o, c) => { o.position.set(p.x, 0.047, p.z); o.scale.set(p.w + 0.5, 0.08, p.d + 0.5); c.set(0xb5a486); }, true);
  W.plotSoil = instanced(new THREE.BoxGeometry(1, 1, 1), withCut(new THREE.MeshLambertMaterial({ color: 0xffffff })), L.plots, (p, o, c) => { o.position.set(p.x, 0.066, p.z); o.scale.set(p.w, 0.108, p.d); const h = hash32(parseInt(p.owner.slice(2, 10), 16) | 0); c.set(0x845c38).offsetHSL(((h % 100) / 100 - 0.5) * 0.05, 0.04, ((h >>> 8) % 100 / 100 - 0.5) * 0.08); }, true);
  if (!W.signGeo) W.signGeo = merge([
    { g: new THREE.BoxGeometry(0.1, 1.18, 0.1), c: 0x6e4326, m: M4(0, 0.59, 0) },
    { g: new THREE.BoxGeometry(1.02, 0.56, 0.07), c: 0xc99555, m: M4(0, 1.1, 0.01) },
    { g: new THREE.BoxGeometry(0.92, 0.46, 0.06), c: 0xf0d7a8, m: M4(0, 1.1, 0.04) },
    { g: new THREE.BoxGeometry(0.78, 0.07, 0.07), c: 0x2f7d47, m: M4(0, 1.24, 0.05) },
  ]);
  const signs = L.plots.filter((p) => p.n >= 3);
  W.plotSigns = instanced(W.signGeo, lam(), signs, (p, o) => { o.position.set(p.x - p.w / 2 - 0.05, 0, p.z + p.d / 2 + 0.05); o.rotation.y = 0.5; });
  W.signCols = signs.map((p) => addCol(p.x - p.w / 2 - 0.05, p.z + p.d / 2 + 0.05, 0.25, { h: 1.3, sign: true }));
  if (W.pond) { W.pond.position.set(L.pond.x, 0.05, L.pond.z); if (W.pondRim) W.pondRim.position.set(L.pond.x, 0.04, L.pond.z); }
}
function relayout() {
  const sig = ownerSig(); if (sig === W.ownerSig) return false;
  const oldAt = new Map(); if (W.L) for (const [id, q] of W.L.pos) oldAt.set(id, { x: q.x, z: q.z });
  const follow = W.pid, stay = follow && W.L?.pos.get(follow) && Math.hypot(W.pos.x - W.L.pos.get(follow).x, W.pos.y - W.L.pos.get(follow).z) < 5;
  let patched = W.liveLaid && W.L ? patchLayout(W.L, [...W.app.byId().values()]) : null;
  if (patched && !patched.changed) { W.ownerSig = sig; return false; }
  if (!patched) { W.L = layout([...W.app.byId().values()]); }
  W.ownerSig = sig; W.liveLaid = true; fillGrid(); if (W.plotEdge) buildPlots(); W.plotKey = null; W.labKey = null;
  if (stay) {
    const q = W.L.pos.get(follow), prev = oldAt.get(follow);
    if (q && prev && Math.hypot(q.x - prev.x, q.z - prev.z) > 1.2) { W.pos.set(q.x, q.z); W.vel.set(0, 0); snapCam(); }
  }
  return true;
}
function heightAt(x, z) { if (W.memInside) return 0; const B = W.L.bounds, dx = Math.max(0, B.minX - 6 - x, x - B.maxX - 6), dz = Math.max(0, B.minZ - 6 - z, z - B.maxZ - 6), d = Math.hypot(dx, dz); return d <= 0 ? 0 : Math.min(9, d * d * 0.02 + Math.sin(x * 0.07) * Math.cos(z * 0.06) * Math.min(1, d / 20) * 2.5); }
const BURROW_MAX = 2.85;
function flyCruise() { const st = W.player?.style; if (!st || st.mode !== 'float') return 0; return 1.4 + (st.hover || 1); }
function isSeed() { return W.player?.p?.seg === 'seed'; }
function burrowing() { return isSeed() && (W.depth || 0) > 0.18; }
function pondDist(x = W.pos.x, z = W.pos.y) { return Math.hypot(x - W.L.pond.x, z - W.L.pond.z); }
function clearanceAt(x, z, ahead = 0) {
  if (W.memInside) { const cruise = flyCruise() || 1.6; return Math.min(7.2, cruise + (W.flyBias || 0)); }
  const ground = heightAt(x, z), cruise = flyCruise() || 1.6;
  let want = ground + cruise + (W.flyBias || 0);
  if (Math.hypot(x - W.L.pond.x, z - W.L.pond.z) < POND_R + 1.2) want = Math.max(want, 3.1);
  const scan = (px, pz) => {
    near(px, pz, (c) => {
      const d = Math.hypot(c.x - px, c.z - pz);
      if (c.pocket && c.solid && d < 1.6) want = Math.max(want, c.top + 0.8);
      else if (!c.pocket && c.h && d < (c.r || 0.5) + 2.0) want = Math.max(want, c.h + 1.05);
    });
  };
  scan(x, z);
  if (ahead > 0) {
    const vx = W.vel?.x || 0, vz = W.vel?.y || 0, sp = Math.hypot(vx, vz);
    const dist = Math.max(ahead, Math.min(8, 2 + sp * 0.55)), nx = sp > 0.05 ? vx / sp : -Math.sin(W.yaw), nz = sp > 0.05 ? vz / sp : -Math.cos(W.yaw);
    scan(x + nx * dist * 0.5, z + nz * dist * 0.5);
    scan(x + nx * dist, z + nz * dist);
  }
  return want;
}
function lastPocket() {
  try {
    const n = Number(String(localStorage.getItem('world:last') || '').trim());
    if (!Number.isInteger(n) || n < 1 || n > SUPPLY) return 0;
    const by = W?.app?.byId?.();
    if (by && !by.has(n)) return 0;
    return n;
  } catch { return 0; }
}
function rememberPocket(id) { try { if (id) localStorage.setItem('world:last', String(id)); } catch {} }
function resetCam() {
  W.flyIn = 0;
  const fl = W.player?.style?.mode === 'float';
  W.pitch = (W.size.w < W.size.h ? 0.52 : 0.42) + (fl ? 0.08 : 0);
  W.dist = clampZoom((W.size.w < W.size.h ? 10 : 8) + (fl ? 1.4 : 0));
  snapCam();
}
function flyUI() {
  const el = $('.wd-fly', W.root); if (!el) return;
  const seed = isSeed(), fl = W.player?.style?.mode === 'float';
  el.hidden = !((fl || seed) && W.mode !== 'form');
  el.dataset.mode = seed ? 'seed' : fl ? 'float' : '';
  const up = $('[data-fly="1"]', el), down = $('[data-fly="-1"]', el);
  if (up) up.setAttribute('aria-label', seed ? 'Surface' : 'Fly higher');
  if (down) down.setAttribute('aria-label', seed ? 'Burrow' : 'Fly lower');
}
function applyUnderFog() {
  if (W.sky) { W.sky.material.uniforms.uUnder.value = 1; W.sky.visible = false; }
  if (W.stars) W.stars.visible = false;
  if (W.moon) W.moon.visible = false;
  W.scene.fog.color.set(0x7a5a3c); W.scene.fog.near = 12; W.scene.fog.far = 58;
  W.renderer.setClearColor(W.scene.fog.color);
  W.scene.background = W.scene.fog.color;
  W.common.uFog.value.set(0.48, 0.35, 0.24); W.common.uFogNear.value = 12; W.common.uFogFar.value = 58;
  if (W.hemi) { W.hemi.intensity = 1.05; W.hemi.color.set(0xffe6c4); }
  if (W.sun) { W.sun.intensity = 0.95; W.sun.color.set(0xffd6a0); W.sun.position.set(-20, 30, 10); }
  W.uSunDir.value.set(-20, 30, 10).normalize();
  W.uSunCol.value.set(1, 0.84, 0.63);
  W.uHemiSky.value.set(0.95, 0.86, 0.7);
  W.uHemiGnd.value.set(0.42, 0.26, 0.16);
}
function updateCut() {
  if (!W.cut) return;
  if (burrowing()) {
    const c = W.camera.position;
    W.cut.value.set(W.pos.x, W.pos.y, c.x, c.z);
    W.cutR.value = 3.7;
  } else W.cutR.value = 0;
}
function applyUnderLook() {
  if (W.memInside) { applyMemRoomLook(); return; }
  const on = burrowing();
  if (W.mole) W.mole.visible = on;
  if (W.skylight) W.skylight.visible = false;
  if (W.shaft) W.shaft.visible = on && !W.lowFx;
  if (W.underCap) W.underCap.visible = on;
  if (W.pondWall) W.pondWall.visible = on;
  if (W.pondPlug) W.pondPlug.visible = on;
  if (W.pondLip) W.pondLip.visible = on;
  const hideUnder = [W.lilyPads, W.lilyBuds, W.grassTufts, W.flowers, W.pond, W.pondRim, W.pondUnder,
    W.pineTrees, W.roundTrees, W.rocks, W.benchesMesh, W.plotSigns, W.plotSoil, W.plotEdge,
    W.ground, W.thirstMesh, W.mist, W.ring, W.burst, W.ribbon, W.splash, W.mound, W.shadow, W.drop, W.sunGlow];
  if (on) {
    for (const m of hideUnder) if (m) m.visible = false;
    if (W.meshes) for (const s of ['seed', 'plant', 'reveal']) if (W.meshes[s]) W.meshes[s].visible = false;
    if (W.pulseMesh) for (const m of W.pulseMesh) if (m) m.visible = false;
    if (W.plotGlow) W.plotGlow.visible = false;
    if (W.plotWash) W.plotWash.visible = false;
  } else {
    const always = [W.lilyPads, W.lilyBuds, W.grassTufts, W.flowers, W.pond, W.pondRim, W.pondUnder,
      W.pineTrees, W.roundTrees, W.rocks, W.benchesMesh, W.plotSigns, W.plotSoil, W.plotEdge,
      W.ground, W.mound, W.shadow, W.drop];
    for (const m of always) if (m) m.visible = true;
    if (W.meshes) for (const s of ['seed', 'plant', 'reveal']) {
      const m = W.meshes[s]; if (!m) continue;
      m.visible = (m.geometry?.instanceCount || 0) > 0;
    }
    if (W.plotGlow) W.plotGlow.visible = !!W.plotGlow._want;
    if (W.plotWash) W.plotWash.visible = !!W.plotWash._want;
  }
  if (W.sky) W.sky.visible = !on;
  if (W.stars) W.stars.visible = !on && W.stars.material.opacity > 0.02;
  if (W.moon) W.moon.visible = !on;
  if (!on && W.scene) W.scene.background = null;
  W.root.classList.toggle('under', on);
  if (W.common?.uUnder) W.common.uUnder.value = on ? 1 : 0;
  if (W.memInside) { applyMemRoomLook(); return; }
  if (W.memorial?.doorRoot) W.memorial.doorRoot.visible = !on;
  if (W.memorial?.room) W.memorial.room.visible = false;
  if (on) updateLabels();
  updateCut();
  if (on) applyUnderFog();
  else if (W.underOn) updateSky(true);
  if (AMB.muffled !== on) AMB.muffle(on);
  if (on !== W.underOn) {
    const g = heightAt(W.pos.x, W.pos.y);
    if (on) burstDirt(W.pos.x, g + 0.15, W.pos.y, false);
    else burstDirt(W.pos.x, g + 0.28, W.pos.y, true);
    W.underOn = on; refreshYou();
  }
}
function stepBurrow(dt, K) {
  if (W.memInside) { W.depth = 0; W.burrowArmed = false; return; }
  if (!isSeed()) { if (W.depth) W.depth = 0; W.burrowArmed = false; return; }
  if ((W.depth || 0) > 0.05 || K.has('c') || K.has('z') || W.flyHold < 0) { try { if (!W.underGrp) buildUnderworld(); } catch {} }
  const dp = pondDist(), inPond = dp < POND_R + 1.15;
  let d = W.depth || 0;
  const downRaw = W.flyHold < 0 || K.has('c') || K.has('z');
  const up = W.flyHold > 0 || K.has(' ') || K.has('r');
  // Ignore a key or fly button that was already held when this roam started, so a stuck C/Z cannot auto-burrow.
  if (!W.burrowArmed) {
    if (!downRaw) W.burrowArmed = true;
  }
  const down = W.burrowArmed && downRaw;
  if (down && !inPond) d += dt * (W.motion ? 3.4 : 8);
  if (up) d -= dt * (W.motion ? 4.2 : 10);
  // Stay well clear of the water volume so the dirt ceiling never opens onto the pond.
  if (dp < POND_R + 2.4) d = Math.min(d, Math.max(0, (dp - POND_R - 1.05) * 1.2));
  if (dp < POND_R + 1.15 || inPond) d = 0;
  W.depth = clamp(d, 0, BURROW_MAX);
}

// ---------------- static world ----------------
function buildStatic() {
  const { L, scene } = W, B = L.bounds, cx = (B.minX + B.maxX) / 2, cz = (B.minZ + B.maxZ) / 2, size = Math.max(B.maxX - B.minX, B.maxZ - B.minZ) + 140;
  // occupancy grid (1 unit): plot index + 1, or -1 for the pond. Used for decor, the mini-map and "which plot am I in".
  fillGrid();
  const G = W.grid, free = (x, z, r = 0) => { for (let dx = -r; dx <= r; dx++) for (let dz = -r; dz <= r; dz++) { const gx = Math.round(x + dx) - G.x0, gz = Math.round(z + dz) - G.z0; if (gx < 0 || gz < 0 || gx >= G.w || gz >= G.h) continue; if (G.a[gz * G.w + gx]) return false; } return true; };
  // sky dome + stars
  const skyMat = new THREE.ShaderMaterial({ side: THREE.BackSide, depthWrite: false, fog: false, uniforms: {
      top: { value: new THREE.Vector3() }, bot: { value: new THREE.Vector3() }, uDirt: { value: new THREE.Vector3(...raw(0x7a5a3c)) },
      uUnder: { value: 0 }, uTime: W.common.uTime, uDay: { value: 1 }, uDusk: { value: 0 }, uRain: { value: 0 }, uCloud: { value: 1 },
      uSunDir: W.uSunDir, uSunCol: W.uSunCol, uSeason: W.uSeason,
    },
    vertexShader: 'varying vec3 vN; void main(){ vN = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: `uniform vec3 top, bot, uDirt, uSunDir, uSunCol, uSeason; uniform float uUnder, uTime, uDay, uDusk, uRain, uCloud;
varying vec3 vN;
void main(){
  float y = vN.y;
  vec3 c = mix(bot, top, smoothstep(-0.04, 0.62, y));
  c = mix(c, uSeason, (1.0 - smoothstep(0.0, 0.38, y)) * 0.18 * uDay);
  c = mix(c, vec3(1.0, 0.48, 0.2), uDusk * (1.0 - uRain) * smoothstep(0.42, -0.05, y) * 0.78);
  float sun = pow(max(0.0, dot(normalize(vN), normalize(uSunDir))), mix(20.0, 90.0, uDay)) * uDay;
  c += uSunCol * sun * (0.65 + 0.7 * (1.0 - uRain));
  float halo = pow(max(0.0, dot(normalize(vN), normalize(uSunDir))), 5.5) * uDay * (1.0 - uRain * 0.6);
  c += uSunCol * halo * 0.22;
  if (uCloud > 0.05 && y > 0.04) {
    vec2 uv = vN.xz / max(0.18, y);
    float t = uTime * 0.018;
    float n = sin(uv.x * 1.15 + t) * sin(uv.y * 0.95 - t * 0.7);
    n += 0.5 * sin(uv.x * 2.4 - t * 1.1 + uv.y * 1.8);
    n = n * 0.5 + 0.5;
    float cl = smoothstep(0.48, 0.86, n) * smoothstep(0.04, 0.28, y) * smoothstep(0.92, 0.5, y);
    cl *= uDay * uCloud * (1.0 - uRain * 0.65);
    vec3 cc = mix(vec3(1.0, 0.98, 0.96), vec3(0.72, 0.76, 0.82), uRain);
    cc = mix(cc, uSunCol, uDusk * 0.35);
    c = mix(c, cc, cl * 0.72);
  }
  c = mix(c, uDirt, uUnder * (1.0 - smoothstep(0.03, 0.16, y)));
  gl_FragColor = vec4(c, 1.0);
}` });
  W.sky = new THREE.Mesh(new THREE.SphereGeometry(380, 24, 12), skyMat); W.sky.renderOrder = -1; W.sky.frustumCulled = false; scene.add(W.sky);
  // Solid dirt lid just under the surface: from below, the ground is a thin edge, and the sky used to flash through that slit.
  { const cap = new THREE.Mesh(new THREE.PlaneGeometry(180, 180), dirtSkin());
    cap.rotation.x = Math.PI / 2; cap.visible = false; cap.frustumCulled = false; cap.renderOrder = -1; W.underCap = cap; scene.add(cap);
    const L = W.L, h = 1;
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(POND_R + 0.18, POND_R + 0.18, h, 48, 1, true), dirtSkin());
    wall.position.set(L.pond.x, -0.5, L.pond.z); wall.visible = false; wall.frustumCulled = false; wall.renderOrder = -1;
    wall.userData.h = h; scene.add(wall); W.pondWall = wall;
    const plug = new THREE.Mesh(new THREE.CircleGeometry(POND_R + 0.28, 48).rotateX(-Math.PI / 2), dirtSkin());
    plug.position.set(L.pond.x, -0.14, L.pond.z); plug.visible = false; plug.frustumCulled = false; plug.renderOrder = -1; scene.add(plug); W.pondPlug = plug;
    const lip = new THREE.Mesh(new THREE.RingGeometry(POND_R - 0.05, POND_R + 1.15, 48).rotateX(-Math.PI / 2), dirtSkin());
    lip.position.set(L.pond.x, -0.1, L.pond.z); lip.visible = false; lip.frustumCulled = false; lip.renderOrder = -1; scene.add(lip); W.pondLip = lip;
  }
  { const n = 500, p = new Float32Array(n * 3), r = rng(7); for (let i = 0; i < n; i++) { const th = r() * Math.PI * 2, ph = Math.acos(r() * 0.9 + 0.08); p[i * 3] = Math.cos(th) * Math.sin(ph) * 350; p[i * 3 + 1] = Math.cos(ph) * 350; p[i * 3 + 2] = Math.sin(th) * Math.sin(ph) * 350; }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(p, 3)); W.stars = new THREE.Points(g, new THREE.PointsMaterial({ color: 0xf4f0ff, size: 2.15, sizeAttenuation: false, transparent: true, opacity: 0, fog: false, depthWrite: false })); W.stars.frustumCulled = false; scene.add(W.stars); }
  // ground: one big vertex-coloured plane, rolling hills beyond the garden
  { const g = new THREE.PlaneGeometry(size, size, 90, 90); g.rotateX(-Math.PI / 2); g.translate(cx, 0, cz); const p = g.attributes.position, col = [], c = new THREE.Color(), r = rng(3);
    for (let i = 0; i < p.count; i++) { const x = p.getX(i), z = p.getZ(i), h = heightAt(x, z); p.setY(i, h - 0.02); const n = Math.sin(x * 0.15) * Math.cos(z * 0.13) * 0.5 + 0.5; c.setHSL(0.33 + n * 0.028 - Math.min(h, 6) * 0.003, 0.36 + r() * 0.07, 0.30 + n * 0.06 + r() * 0.035 + Math.min(h, 6) * 0.008); col.push(c.r, c.g, c.b); }
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); g.computeVertexNormals();
    const gm = groundMat(); W.ground = new THREE.Mesh(g, gm); W.ground.renderOrder = -1; W.uWet = gm.uniforms.uWet; scene.add(W.ground); }
  W.colliders = []; W.hashT = new Map(); W.signCols = [];
  // plots: a stone edge and tilled soil, plus signposts on plots with 3+ Pockets
  buildPlots();
  // pond
  { const pondMat = new THREE.ShaderMaterial({ transparent: false, toneMapped: false, uniforms: {
        uTime: W.common.uTime, uDay: { value: 1 }, uRain: { value: 0 }, uFog: W.common.uFog, uFogNear: W.common.uFogNear, uFogFar: W.common.uFogFar,
        uSunCol: W.uSunCol, uSunDir: W.uSunDir, uSeason: W.uSeason,
      },
      vertexShader: `varying vec3 vW; varying vec2 vUv;
void main(){ vUv = uv; vW = (modelMatrix * vec4(position,1.0)).xyz; gl_Position = projectionMatrix * viewMatrix * vec4(vW,1.0); }`,
      fragmentShader: `uniform float uTime, uDay, uFogNear, uFogFar, uRain; uniform vec3 uFog, uSunCol, uSunDir, uSeason; varying vec3 vW; varying vec2 vUv;
float worldFog(float dist, float near, float far){ float t = clamp((dist - near) / max(far - near, 0.001), 0.0, 1.0); t = t * t * (3.0 - 1.4 * t); return clamp(t, 0.0, 1.0); }
void main(){
  float r = length(vUv - 0.5) * 2.0;
  float w = sin(vW.x * 1.35 + uTime * 1.15) * 0.5 + sin(vW.z * 1.7 + uTime * 0.85) * 0.5;
  w += uRain * 0.35 * sin(vW.x * 7.5 + uTime * 5.5) * sin(vW.z * 6.2 - uTime * 4.8);
  vec3 deep = mix(vec3(0.07, 0.14, 0.32), vec3(0.08, 0.30, 0.52), uDay);
  vec3 shallow = mix(vec3(0.16, 0.30, 0.46), vec3(0.40, 0.76, 0.86), uDay);
  shallow = mix(shallow, uSeason, 0.12 * uDay);
  vec3 col = mix(deep, shallow, clamp(0.35 + w * 0.18 + (1.0 - r) * 0.45, 0.0, 1.0));
  float shore = smoothstep(0.78, 1.0, r);
  col = mix(col, col * vec3(0.55, 0.64, 0.58), shore * 0.5);
  vec3 V = normalize(cameraPosition - vW);
  float fres = pow(1.0 - max(0.0, V.y), 1.45);
  vec3 skyRef = mix(mix(uFog, uSunCol, 0.34 * uDay), uSeason, 0.14 * uDay);
  col = mix(col, skyRef, 0.09 * uDay + fres * (0.46 + 0.2 * uDay));
  col = mix(col, col * vec3(0.52, 0.70, 0.48), fres * (1.0 - V.y) * 0.14 * uDay);
  vec3 N = normalize(vec3(w * 0.25, 1.0, w * 0.18));
  vec3 L = normalize(uSunDir);
  vec3 H = normalize(L + V);
  float down = smoothstep(0.22, 0.85, max(0.0, V.y));
  float spec = pow(max(0.0, dot(N, H)), mix(48.0, 16.0, down)) * (0.18 + 0.55 * uDay) * (1.0 - uRain * 0.5) * (1.0 - 0.7 * down);
  col += uSunCol * spec;
  float cx = vW.x * 0.86 + vW.z * 0.52, cz = vW.z * 0.86 - vW.x * 0.52;
  float cau = sin(cx * 2.35 + uTime * 0.7) * sin(cz * 2.05 - uTime * 0.55);
  cau = 0.62 * cau + 0.38 * sin((cx + cz) * 1.25 + uTime * 0.4);
  col += uSunCol * pow(max(0.0, cau), 2.0) * (0.07 - 0.045 * down) * uDay * (1.0 - uRain) * (1.0 - r);
  col += vec3(0.12, 0.28, 0.5) * (1.0 - uDay) * 0.38;
  col = mix(col, col * 0.82, uRain * 0.45);
  float fogf = worldFog(length(vW - cameraPosition), uFogNear, uFogFar);
  gl_FragColor = vec4(mix(col, uFog, fogf), 1.0);
}` });
    const pm = new THREE.Mesh(new THREE.CircleGeometry(POND_R, 48).rotateX(-Math.PI / 2), pondMat); pm.position.set(L.pond.x, 0.05, L.pond.z); scene.add(pm); W.pond = pm; W.pondU = pondMat.uniforms;
    const rim = new THREE.Mesh(new THREE.RingGeometry(POND_R, POND_R + 0.95, 48).rotateX(-Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0xe2d2a4 })); rim.position.set(L.pond.x, 0.04, L.pond.z); scene.add(rim); W.pondRim = rim;
    const under = new THREE.Mesh(new THREE.CircleGeometry(POND_R, 40).rotateX(Math.PI / 2), new THREE.MeshLambertMaterial({ color: 0x245a82, emissive: 0x0a2033, side: THREE.FrontSide })); under.position.set(L.pond.x, -0.02, L.pond.z); scene.add(under); W.pondUnder = under;
    const r = rng(11), pads = Array.from({ length: 16 }, () => { const a = r() * Math.PI * 2, d = 1.4 + r() * (POND_R - 2.3); return { x: L.pond.x + Math.cos(a) * d, z: L.pond.z + Math.sin(a) * d, s: 0.38 + r() * 0.38 }; });
    W.lilyPads = instanced(new THREE.CylinderGeometry(1, 1, 0.04, 9), new THREE.MeshLambertMaterial({ color: 0x68b85a }), pads, (p, o) => { o.position.set(p.x, 0.08, p.z); o.scale.set(p.s, 1, p.s); });
    const buds = pads.filter((_, i) => i % 3 === 0);
    W.lilyBuds = instanced(new THREE.SphereGeometry(0.07, 6, 5), new THREE.MeshLambertMaterial({ color: 0xfff2dc }), buds, (p, o) => { o.position.set(p.x, 0.14, p.z); }); }
  // trees: a forest ring on the hills plus a few inside the garden (spirits drift over them), rocks
  const r = rng(5), pines = [], rounds = [], rocks = [];
  for (let i = 0; i < 520; i++) { const side = r(), t = r(), off = 3 + Math.pow(r(), 0.7) * 34; let x, z; if (side < 0.25) { x = lerp(B.minX - 40, B.maxX + 40, t); z = B.minZ - off; } else if (side < 0.5) { x = lerp(B.minX - 40, B.maxX + 40, t); z = B.maxZ + off; } else if (side < 0.75) { z = lerp(B.minZ, B.maxZ, t); x = B.minX - off; } else { z = lerp(B.minZ, B.maxZ, t); x = B.maxX + off; } (r() < 0.6 ? pines : rounds).push({ x, z, s: 0.8 + r() * 0.9, y: heightAt(x, z) }); }
  for (let i = 0, n = 0; i < 4000 && n < 80; i++) { const x = lerp(B.minX + 3, B.maxX - 3, r()), z = lerp(B.minZ + 3, B.maxZ - 3, r()); if (!free(x, z, 2)) continue; (r() < 0.5 ? pines : rounds).push({ x, z, s: 0.75 + r() * 0.5, y: 0, inner: true }); n++; }
  for (let i = 0, n = 0; i < 3000 && n < 70; i++) { const x = lerp(B.minX + 2, B.maxX - 2, r()), z = lerp(B.minZ + 2, B.maxZ - 2, r()); if (!free(x, z, 1)) continue; rocks.push({ x, z, s: 0.3 + r() * 0.5, y: 0, ry: r() * 6 }); n++; }
  for (let i = 0; i < 26; i++) { const a = i / 26 * Math.PI * 2; rocks.push({ x: L.pond.x + Math.cos(a) * (POND_R + 0.6), z: L.pond.z + Math.sin(a) * (POND_R + 0.6), s: 0.35 + r() * 0.25, y: 0, ry: r() * 6, rim: true }); }
  const pineGeo = merge([{ g: new THREE.CylinderGeometry(0.14, 0.22, 1.2, 5), c: 0x7a4f2c, m: M4(0, 0.6, 0) }, { g: new THREE.ConeGeometry(1.15, 1.9, 6), c: 0x2a6f38, m: M4(0, 1.75, 0) }, { g: new THREE.ConeGeometry(0.85, 1.5, 6), c: 0x357f42, m: M4(0, 2.6, 0) }, { g: new THREE.ConeGeometry(0.5, 1.0, 6), c: 0x44924e, m: M4(0, 3.3, 0) }]);
  const rotY = (rad, x, y, z) => new THREE.Matrix4().makeRotationY(rad).setPosition(x, y, z);
  const roundGeo = merge([
    { g: new THREE.CylinderGeometry(0.16, 0.24, 1.4, 5), c: 0x80532e, m: M4(0, 0.7, 0) },
    { g: new THREE.ConeGeometry(1.22, 1.65, 5), c: 0x3d7a36, m: M4(0, 1.85, 0) },
    { g: new THREE.ConeGeometry(1.02, 1.4, 5), c: 0x4b8e42, m: rotY(0.7, 0.38, 2.42, 0.18) },
    { g: new THREE.ConeGeometry(0.92, 1.28, 5), c: 0x5aa34c, m: rotY(-0.9, -0.32, 2.52, -0.16) },
    { g: new THREE.ConeGeometry(0.72, 1.08, 5), c: 0x458c3e, m: M4(0.06, 3.02, 0.04) },
  ]);
  const treeFn = (t, o, c) => { o.position.set(t.x, t.y, t.z); o.scale.setScalar(t.s); o.rotation.y = (t.x * 13.1 + t.z) % 6.28; c.setScalar(0.88 + ((t.x * 7 + t.z * 3) % 1 + 1) % 1 * 0.24); };
  W.pineTrees = instanced(pineGeo, sway(lam(), 0.042), pines, treeFn, true); W.roundTrees = instanced(roundGeo, sway(lam(), 0.05), rounds, treeFn, true);
  W.rocks = instanced(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), rocks, (k, o, c) => { o.position.set(k.x, k.y + k.s * 0.25, k.z); o.scale.set(k.s, k.s * 0.6, k.s * 0.9); o.rotation.y = k.ry; c.setHSL(0.08, 0.06, 0.55 + (k.ry % 1) * 0.15); }, true);
  for (const t of [...pines, ...rounds]) addCol(t.x, t.z, 0.55 * t.s, { h: (t.y || 0) + 4.0 * t.s, tree: true });
  for (const k of rocks) if (!k.rim) addCol(k.x, k.z, k.s * 0.8, { h: k.s });
  // grass tufts and flowers on the paths
  const tufts = [], flowers = [];
  for (let i = 0; i < 9000 && (tufts.length < 1800 || flowers.length < 700); i++) { const x = lerp(B.minX, B.maxX, r()), z = lerp(B.minZ, B.maxZ, r()); if (!free(x, z, 0)) continue; if (flowers.length < 700 && r() < 0.3) flowers.push({ x, z, h: r() }); else if (tufts.length < 1800) tufts.push({ x, z, s: 0.5 + r() * 0.6, ry: r() * 6 }); }
  const tuftGeo = merge([{ g: new THREE.ConeGeometry(0.12, 0.5, 3), c: 0x3f7a32, m: M4(0, 0.25, 0) }, { g: new THREE.ConeGeometry(0.1, 0.38, 3), c: 0x4d8a3c, m: M4(0.13, 0.19, 0.05) }, { g: new THREE.ConeGeometry(0.1, 0.42, 3), c: 0x356b2a, m: M4(-0.1, 0.21, -0.08) }]);
  W.grassTufts = instanced(tuftGeo, sway(lam()), tufts, (t, o) => { o.position.set(t.x, 0, t.z); o.scale.setScalar(t.s); o.rotation.y = t.ry; });
  const FL = [0xff8fb1, 0xffd34d, 0xffffff, 0xb79cff, 0xff7a59, 0x8fd3ff, 0xffc0d8];
  const flGeo = merge([{ g: new THREE.CylinderGeometry(0.02, 0.02, 0.35, 3), c: 0x4f8f34, m: M4(0, 0.17, 0) }, { g: new THREE.IcosahedronGeometry(0.11, 0), c: 0xffffff, m: M4(0, 0.38, 0) }]);
  W.flowers = instanced(flGeo, sway(lam()), flowers, (f, o, c) => { o.position.set(f.x, 0, f.z); c.set(FL[Math.floor(f.h * FL.length)]); }, true);
  // shared dynamic bits
  W.shadowTex = radialTex('rgba(0,0,0,0.42)', 'rgba(0,0,0,0)');
  W.glowTex = radialTex('rgba(255,255,255,1)', 'rgba(255,255,255,0)');
  { const mm = new THREE.SpriteMaterial({ map: W.glowTex, color: 0xfff3d0, transparent: true, opacity: 0, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }); W.moon = new THREE.Sprite(mm); W.moon.scale.set(42, 42, 1); W.moon.position.set(90, 210, -120); W.moon.frustumCulled = false; scene.add(W.moon);
    const sm = new THREE.SpriteMaterial({ map: W.glowTex, color: 0xffe2a0, transparent: true, opacity: 0, depthWrite: false, fog: false, blending: THREE.AdditiveBlending }); W.sunGlow = new THREE.Sprite(sm); W.sunGlow.scale.set(70, 70, 1); W.sunGlow.frustumCulled = false; scene.add(W.sunGlow); }
  { // soft ground mist cards — dusk, dawn, and light rain
    const mg = new THREE.PlaneGeometry(28, 10);
    const mm = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, toneMapped: false, side: THREE.DoubleSide, uniforms: { uOp: { value: 0 }, uCol: { value: new THREE.Vector3(0.9, 0.93, 0.96) } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
      fragmentShader: 'uniform float uOp; uniform vec3 uCol; varying vec2 vUv; void main(){ float a = uOp * smoothstep(0.,.2,vUv.y) * smoothstep(1.,.45,vUv.y) * (1. - length((vUv-vec2(.5,.5))*vec2(1.4,1.1))); if(a<0.01) discard; gl_FragColor = vec4(uCol, a); }' });
    W.mist = new THREE.Group();
    for (let i = 0; i < 3; i++) { const m = new THREE.Mesh(mg, i ? mm.clone() : mm); m.rotation.x = -0.12; W.mist.add(m); }
    W.mist.visible = false; W.mist.frustumCulled = false; scene.add(W.mist); }
  W.ring = new THREE.Mesh(new THREE.RingGeometry(0.7, 0.95, 28).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffd76a, transparent: true, opacity: 0.9, depthWrite: false })); W.ring.visible = false; scene.add(W.ring);
  {
    const mk = (op0) => new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, toneMapped: false, fog: false, side: THREE.DoubleSide,
      uniforms: { uOp: { value: op0 }, uCol: { value: new THREE.Vector3(1, 0.93, 0.68) } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.); }',
      fragmentShader: `uniform float uOp; uniform vec3 uCol; varying vec2 vUv;
void main(){
  vec2 p = vUv * 2.0 - 1.0;
  float d = length(p);
  float a = uOp * smoothstep(1.0, 0.12, d) * (0.45 + 0.55 * smoothstep(0.65, 0.0, d));
  if (a < 0.012) discard;
  gl_FragColor = vec4(uCol, a);
}`,
    });
    const plane = () => new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    W.plotGlow = new THREE.Mesh(plane(), mk(0.26)); W.plotGlow.position.y = 0.12; W.plotGlow.visible = false; W.plotGlow.renderOrder = 0; W.plotGlow._want = false; scene.add(W.plotGlow);
    W.plotWash = new THREE.Mesh(plane(), mk(0.11)); W.plotWash.position.y = 0.07; W.plotWash.visible = false; W.plotWash.renderOrder = -1; W.plotWash._want = false; scene.add(W.plotWash);
  }
  { const n = CFG.THIRST_MAX, geo = new THREE.CircleGeometry(0.55, 20); geo.rotateX(-Math.PI / 2);
    W.thirstMesh = new THREE.InstancedMesh(geo, new THREE.MeshBasicMaterial({ color: 0xff7a45, transparent: true, opacity: 0.38, depthWrite: false, side: THREE.DoubleSide }), n);
    W.thirstMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage); W.thirstMesh.count = 0; W.thirstMesh.frustumCulled = false; W.thirstMesh.renderOrder = 1; W.thirstMesh.position.y = 0.05; scene.add(W.thirstMesh);
    W.pulseMesh = [];
    for (let i = 0; i < 6; i++) { const m = new THREE.Mesh(new THREE.RingGeometry(0.4, 0.72, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffe08a, transparent: true, opacity: 0, depthWrite: false })); m.visible = false; m.renderOrder = 2; scene.add(m); W.pulseMesh.push(m); }
    W.pulses = []; W.liveT = []; }
  { const n = 90, g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3).fill(-50), 3)); g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    W.parts = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.3, vertexColors: true, map: W.glowTex, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending })); W.parts.frustumCulled = false; W.pl = Array.from({ length: n }, () => ({ life: 0 })); W.pi = 0; scene.add(W.parts); }
  { const n = 80, g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3).fill(-50), 3)); g.setAttribute('color', new THREE.BufferAttribute(new Float32Array(n * 3), 3));
    W.dirt = new THREE.Points(g, new THREE.PointsMaterial({ size: 0.4, vertexColors: true, map: W.glowTex, transparent: true, depthWrite: false, blending: THREE.NormalBlending, opacity: 0.95 })); W.dirt.frustumCulled = false; W.dl = Array.from({ length: n }, () => ({ life: 0 })); W.di = 0; scene.add(W.dirt); }
  // a few benches around the pond, for sitting and looking at the water
  { const a0 = [0.55, 2.4, 4.3];
    const seats = a0.map((a) => ({ x: L.pond.x + Math.cos(a) * (POND_R + 1.75), z: L.pond.z + Math.sin(a) * (POND_R + 1.75), a }));
    const benchGeo = merge([
      { g: new THREE.BoxGeometry(1.15, 0.08, 0.38), c: 0x8a5a30, m: M4(0, 0.42, 0) },
      { g: new THREE.BoxGeometry(1.15, 0.34, 0.08), c: 0x7a4c28, m: M4(0, 0.62, -0.16) },
      { g: new THREE.BoxGeometry(0.08, 0.42, 0.36), c: 0x6a4024, m: M4(-0.5, 0.21, 0) },
      { g: new THREE.BoxGeometry(0.08, 0.42, 0.36), c: 0x6a4024, m: M4(0.5, 0.21, 0) },
    ]);
    W.benchesMesh = instanced(benchGeo, lam(), seats, (b, o) => { o.position.set(b.x, 0, b.z); o.rotation.y = Math.atan2(L.pond.x - b.x, L.pond.z - b.z); });
    W.benches = seats;
    for (const b of seats) addCol(b.x, b.z, 0.45, { h: 0.7, bench: true }); }
  { const ring = new THREE.Mesh(new THREE.RingGeometry(0.18, 0.72, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x5a3418, transparent: true, opacity: 0, depthWrite: false, side: THREE.DoubleSide })); ring.visible = false; ring.renderOrder = 4; scene.add(ring); W.burst = ring; W.burstT = 0; W.burstLife = 0; }
  { const n = 12, g = new THREE.RingGeometry(0.16, 0.34, 10).rotateX(-Math.PI / 2);
    W.ribbon = new THREE.InstancedMesh(g, new THREE.MeshBasicMaterial({ color: 0xe0b77e, transparent: true, opacity: 0.85, depthWrite: false, side: THREE.DoubleSide }), n); W.ribbon.count = 0; W.ribbon.frustumCulled = false; W.ribbon.renderOrder = 3; scene.add(W.ribbon); W.ribbonPts = []; }
  { // rain: thin camera-facing quads (lines are 1px and vanish on bright days), plus little splash rings
    const n = 300, g = new THREE.BufferGeometry(), idx = new Uint16Array(n * 6), uv = new Float32Array(n * 8);
    for (let i = 0; i < n; i++) { idx.set([i * 4, i * 4 + 1, i * 4 + 2, i * 4 + 2, i * 4 + 1, i * 4 + 3], i * 6); uv.set([0, 1, 1, 1, 0, 0, 1, 0], i * 8); }
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 12).fill(-80), 3)); g.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); g.setIndex(new THREE.BufferAttribute(idx, 1));
    const rm = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, toneMapped: false, side: THREE.DoubleSide, uniforms: { uCol: { value: new THREE.Vector3(...raw(0x56708c)) }, uOp: { value: 0 } },
      vertexShader: 'varying vec2 vUv; varying float vD; void main(){ vUv = uv; vD = distance(position, cameraPosition); gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.); }',
      fragmentShader: 'uniform vec3 uCol; uniform float uOp; varying vec2 vUv; varying float vD; void main(){ float a = uOp * smoothstep(0., .35, vUv.y) * (1. - abs(vUv.x * 2. - 1.)) * smoothstep(2., 5., vD); if (a < 0.01) discard; gl_FragColor = vec4(uCol, a); }' });
    W.rain = new THREE.Mesh(g, rm); W.rain.renderOrder = 6; W.rain.frustumCulled = false; W.rain.visible = false; W.rainN = n; W.rainP = Array.from({ length: n }, () => ({ x: 0, y: -20, z: 0, v: 4 })); scene.add(W.rain);
    const sn = 40, sg = new THREE.InstancedBufferGeometry().copy(new THREE.RingGeometry(0.7, 1, 16).rotateX(-Math.PI / 2)); sg.instanceCount = 0;
    sg.setAttribute('aSp', new THREE.InstancedBufferAttribute(new Float32Array(sn * 4).fill(-80), 4));
    const sm = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, toneMapped: false, side: THREE.DoubleSide, uniforms: { uCol: { value: new THREE.Vector3(0.9, 0.95, 1) }, uOp: { value: 0.55 } },
      vertexShader: 'attribute vec4 aSp; varying float vA; void main(){ vA = aSp.w; float r = .06 + aSp.w * .4; gl_Position = projectionMatrix * viewMatrix * vec4(aSp.xyz + position * r, 1.); }',
      fragmentShader: 'uniform vec3 uCol; uniform float uOp; varying float vA; void main(){ float a = uOp * (1. - vA); if (vA >= 1.) discard; gl_FragColor = vec4(uCol, a); }' });
    W.splash = new THREE.Mesh(sg, sm); W.splash.frustumCulled = false; W.splash.renderOrder = 5; W.splash.visible = false; W.splashN = sn; W.splashI = 0; W.splashA = new Float32Array(sn).fill(1); scene.add(W.splash); }
  // Heavy roots and floor can wait until the first idle slice, or the first burrow.
  W._underQueued = true;
  const later = () => { try { if (W && !W.underGrp) buildUnderworld(); } catch {} };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(later, { timeout: 2200 });
  else setTimeout(later, 700);
}
function buildUnderworld() {
  if (W.underGrp) return;
  const L = W.L, B = L.bounds, cx = (B.minX + B.maxX) / 2, cz = (B.minZ + B.maxZ) / 2, size = Math.max(B.maxX - B.minX, B.maxZ - B.minZ) + 80, r = rng(19);
  const grp = new THREE.Group(); W.underGrp = grp; W.scene.add(grp);
  { const fg = new THREE.PlaneGeometry(size, size, 48, 48); fg.rotateX(-Math.PI / 2); fg.translate(cx, -BURROW_MAX - 0.4, cz);
    const fp = fg.attributes.position, fc = [], col = new THREE.Color();
    for (let i = 0; i < fp.count; i++) { const x = fp.getX(i), z = fp.getZ(i), n = Math.sin(x * 0.28) * Math.cos(z * 0.24) + Math.sin(x * 0.7) * 0.35;
      const peb = ((hash32((x * 31) | 0 ^ (z * 17) | 0) % 100) / 100);
      fp.setY(i, fp.getY(i) + n * 0.18 + (peb - 0.5) * 0.16);
      col.setHSL(0.075, 0.46, 0.26 + n * 0.06 + peb * 0.08); fc.push(col.r, col.g, col.b); }
    fg.setAttribute('color', new THREE.Float32BufferAttribute(fc, 3)); fg.computeVertexNormals();
    const floorMat = new THREE.ShaderMaterial({ lights: false, vertexColors: true, toneMapped: false, uniforms: { uFog: W.common.uFog, uFogNear: W.common.uFogNear, uFogFar: W.common.uFogFar, uHemiGnd: W.uHemiGnd, uHemiSky: W.uHemiSky },
      vertexShader: `varying vec3 vCol, vW; void main(){ vCol = color; vec4 w = modelMatrix * vec4(position,1.0); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
      fragmentShader: `uniform vec3 uFog, uHemiGnd, uHemiSky; uniform float uFogNear, uFogFar; varying vec3 vCol, vW;
float worldFog(float dist, float near, float far){ float t = clamp((dist - near) / max(far - near, 0.001), 0.0, 1.0); t = t * t * (3.0 - 1.4 * t); return clamp(t, 0.0, 1.0); }
void main(){
  float n = fract(sin(dot(vW.xz, vec2(12.9898, 78.233))) * 43758.5453);
  float n2 = fract(sin(dot(vW.xz * 3.7, vec2(39.346, 11.71))) * 21021.19);
  float n3 = fract(sin(dot(vW.xz * 7.1, vec2(7.13, 67.31))) * 9331.3);
  vec3 dirt = vCol * (0.88 + n * 0.22);
  dirt = mix(dirt, vec3(0.22, 0.13, 0.08), smoothstep(0.55, 0.62, abs(sin(vW.x * 0.55 + vW.z * 0.2))) * 0.35);
  dirt = mix(dirt, vec3(0.48, 0.36, 0.26), smoothstep(0.84, 0.95, n2) * 0.7);
  dirt = mix(dirt, vec3(0.18, 0.11, 0.07), smoothstep(0.93, 0.99, n3) * 0.5);
  vec3 lit = dirt * (uHemiGnd * 0.85 + uHemiSky * 0.35);
  float fogf = worldFog(length(vW - cameraPosition), uFogNear, uFogFar);
  gl_FragColor = vec4(mix(lit, uFog, fogf), 1.0);
}` });
    const floor = new THREE.Mesh(fg, floorMat); floor.position.y = 0; grp.add(floor); W.underFloor = floor; }
  const roots = [], runners = [], stones = [];
  const inPond = (x, z, pad) => Math.hypot(x - L.pond.x, z - L.pond.z) < POND_R + pad;
  for (let i = 0, n = 0; i < 12000 && n < 240; i++) {
    const x = lerp(B.minX + 2, B.maxX - 2, r()), z = lerp(B.minZ + 2, B.maxZ - 2, r());
    if (inPond(x, z, 1.6)) continue;
    roots.push({ x, z, s: 0.75 + r() * 1.05, ry: r() * 6.28, rx: (r() - 0.5) * 0.45, h: 1.2 + r() * 1.6 }); n++;
  }
  for (let i = 0, n = 0; i < 6000 && n < 90; i++) {
    const x = lerp(B.minX + 2, B.maxX - 2, r()), z = lerp(B.minZ + 2, B.maxZ - 2, r());
    if (inPond(x, z, 1.6)) continue;
    runners.push({ x, z, s: 0.8 + r() * 0.7, ry: r() * 6.28, y: -0.7 - r() * 1.5 }); n++;
  }
  for (let i = 0, n = 0; i < 5000 && n < 90; i++) {
    const x = lerp(B.minX + 2, B.maxX - 2, r()), z = lerp(B.minZ + 2, B.maxZ - 2, r());
    if (inPond(x, z, 1.4)) continue;
    stones.push({ x, z, s: 0.16 + r() * 0.38, y: -0.45 - r() * 1.9, ry: r() * 6 }); n++;
  }
  const rootGeo = merge([
    { g: new THREE.CylinderGeometry(0.055, 0.14, 1, 6), c: 0x7a4a28, m: M4(0, -0.5, 0) },
    { g: new THREE.CylinderGeometry(0.035, 0.07, 0.75, 5), c: 0x8a5a32, m: new THREE.Matrix4().makeRotationZ(0.75).setPosition(0.24, -0.95, 0) },
    { g: new THREE.CylinderGeometry(0.03, 0.06, 0.62, 4), c: 0x6a3c20, m: new THREE.Matrix4().makeRotationZ(-0.65).setPosition(-0.2, -0.88, 0.08) },
    { g: new THREE.SphereGeometry(0.08, 5, 4), c: 0x5a3018, m: M4(0, -1.02, 0) },
  ]);
  instanced(rootGeo, lam(), roots, (t, o, c) => { o.position.set(t.x, -0.02, t.z); o.scale.set(t.s, t.h, t.s); o.rotation.set(t.rx, t.ry, 0); c.setScalar(0.88 + ((t.x * 5 + t.z) % 1 + 1) % 1 * 0.22); }, true);
  const runGeo = merge([
    { g: new THREE.CylinderGeometry(0.04, 0.05, 1.4, 5), c: 0x6d4024, m: new THREE.Matrix4().makeRotationZ(1.2).setPosition(0.4, 0, 0) },
    { g: new THREE.CylinderGeometry(0.03, 0.04, 0.7, 4), c: 0x7a4c2a, m: new THREE.Matrix4().makeRotationY(0.7).multiply(new THREE.Matrix4().makeRotationZ(0.9)).setPosition(0.15, -0.1, 0.3) },
  ]);
  instanced(runGeo, lam(), runners, (t, o, c) => { o.position.set(t.x, t.y, t.z); o.scale.setScalar(t.s); o.rotation.y = t.ry; c.setScalar(0.9 + (t.ry % 1) * 0.15); }, true);
  instanced(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), stones, (k, o, c) => { o.position.set(k.x, k.y, k.z); o.scale.set(k.s, k.s * 0.75, k.s * 0.95); o.rotation.y = k.ry; c.setHSL(0.07, 0.22, 0.38 + (k.ry % 1) * 0.14); }, true);
  const gravel = [], tangles = [];
  for (let i = 0, n = 0; i < 8000 && n < 160; i++) {
    const x = lerp(B.minX + 2, B.maxX - 2, r()), z = lerp(B.minZ + 2, B.maxZ - 2, r());
    if (inPond(x, z, 1.4)) continue;
    gravel.push({ x, z, s: 0.06 + r() * 0.11, y: -BURROW_MAX - 0.15 - r() * 0.2, ry: r() * 6 }); n++;
  }
  for (let i = 0, n = 0; i < 5000 && n < 80; i++) {
    const x = lerp(B.minX + 2, B.maxX - 2, r()), z = lerp(B.minZ + 2, B.maxZ - 2, r());
    if (inPond(x, z, 1.6)) continue;
    tangles.push({ x, z, s: 0.7 + r() * 0.8, y: -BURROW_MAX + 0.15 + r() * 0.5, ry: r() * 6.28 }); n++;
  }
  instanced(new THREE.DodecahedronGeometry(1, 0), new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true }), gravel, (k, o, c) => { o.position.set(k.x, k.y, k.z); o.scale.set(k.s, k.s * 0.7, k.s * 0.9); o.rotation.y = k.ry; c.setHSL(0.08, 0.18, 0.3 + (k.ry % 1) * 0.2); }, true);
  const tangGeo = merge([
    { g: new THREE.CylinderGeometry(0.03, 0.045, 1.1, 4), c: 0x5a341c, m: new THREE.Matrix4().makeRotationZ(1.15).setPosition(0.3, 0, 0) },
    { g: new THREE.CylinderGeometry(0.02, 0.035, 0.7, 4), c: 0x6a4024, m: new THREE.Matrix4().makeRotationY(0.9).multiply(new THREE.Matrix4().makeRotationZ(0.7)).setPosition(-0.1, 0.05, 0.25) },
  ]);
  instanced(tangGeo, lam(), tangles, (t, o, c) => { o.position.set(t.x, t.y, t.z); o.scale.setScalar(t.s); o.rotation.y = t.ry; c.setScalar(0.85 + (t.ry % 1) * 0.2); }, true);
  // gold wire frames of every plot, two depths, so you can still navigate
  const bars = [];
  for (const p of L.plots) {
    const y1 = -0.22, y2 = -1.15;
    for (const y of [y1, y2]) {
      bars.push({ x: p.x, z: p.z - p.d / 2, y, w: p.w + 0.16, d: 0.07 });
      bars.push({ x: p.x, z: p.z + p.d / 2, y, w: p.w + 0.16, d: 0.07 });
      bars.push({ x: p.x - p.w / 2, z: p.z, y, w: 0.07, d: p.d + 0.16 });
      bars.push({ x: p.x + p.w / 2, z: p.z, y, w: 0.07, d: p.d + 0.16 });
    }
  }
  W.underPlots = instanced(new THREE.BoxGeometry(1, 0.05, 1), new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, toneMapped: false,
    // Fade the wire frames out with distance: far frames used to stack into one bright line at the cutaway lip.
    uniforms: { uCol: { value: new THREE.Vector3(...raw(0xf0cf95)) }, uOp: { value: 0.8 } },
    vertexShader: 'varying float vD; void main(){ vec4 w = modelMatrix * instanceMatrix * vec4(position, 1.); vD = distance(w.xyz, cameraPosition); gl_Position = projectionMatrix * viewMatrix * w; }',
    fragmentShader: 'uniform vec3 uCol; uniform float uOp; varying float vD; void main(){ float a = uOp * (1. - smoothstep(5., 17., vD)); if (a < 0.01) discard; gl_FragColor = vec4(uCol, a); }' }), bars, (p, o) => { o.position.set(p.x, p.y, p.z); o.scale.set(p.w, 1, p.d); });
  // surface mound + skylight + light shaft that follow a burrowing seed
  const moleG = merge([
    { g: new THREE.SphereGeometry(0.42, 8, 6, 0, Math.PI * 2, 0, Math.PI / 2), c: 0x7a5230, m: M4(0, 0, 0) },
    { g: new THREE.DodecahedronGeometry(0.16, 0), c: 0x8a5a36, m: M4(0.22, 0.12, 0.1) },
    { g: new THREE.DodecahedronGeometry(0.12, 0), c: 0x6a4024, m: M4(-0.18, 0.08, 0.16) },
  ]);
  const mole = new THREE.Mesh(moleG, lam()); mole.position.y = 0.12; mole.visible = false; W.scene.add(mole); W.mole = mole;
  const skyM = new THREE.SpriteMaterial({ map: W.glowTex, color: 0xffe6b0, transparent: true, opacity: 0.7, depthWrite: false, blending: THREE.AdditiveBlending });
  const sl = new THREE.Sprite(skyM); sl.scale.set(2.8, 2.8, 1); sl.visible = false; sl.renderOrder = 3; W.scene.add(sl); W.skylight = sl;
  const shaft = new THREE.Mesh(
    new THREE.CylinderGeometry(0.18, 1.25, 1, 12, 1, true),
    new THREE.MeshBasicMaterial({ color: 0xffe2a8, transparent: true, opacity: 0.2, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide })
  );
  shaft.visible = false; shaft.frustumCulled = false; W.scene.add(shaft); W.shaft = shaft;
}
function hkey(x, z) { return (Math.floor(x / 4) + 512) * 2048 + Math.floor(z / 4) + 512; }
function addCol(x, z, r, extra = {}) { const c = { x, z, r, ...extra }; W.colliders.push(c); const k = hkey(x, z); let a = W.hashT.get(k); if (!a) W.hashT.set(k, a = []); a.push(c); return c; }
function near(x, z, fn) { const gx = Math.floor(x / 4) + 512, gz = Math.floor(z / 4) + 512; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) { const a = W.hashT.get((gx + i) * 2048 + gz + j); if (a) for (const c of a) fn(c); } }

// ---------------- pockets (instanced billboards: 3 draw calls for all 2,500) ----------------
const VS = `
uniform float uTime, uMotion, uHi, uHide, uWind;
uniform vec2 uWindDir;
uniform float uBumpId[8]; uniform float uBumpAge[8];
attribute vec3 iPos; attribute vec4 iRect; attribute vec2 iSize; attribute vec4 iAnim; attribute vec4 iTint; attribute vec2 iMisc;
varying vec2 vUv; varying vec2 vLocal; varying vec3 vTint; varying float vFog; varying float vHi; varying float vBlob; varying float vNightOk; varying float vH;
void main(){
  vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]); right.y = 0.; right = normalize(right + vec3(1e-5, 0., 0.));
  float hide = abs(iMisc.x - uHide) < 0.5 ? 0. : 1.;
  float hi = abs(iMisc.x - uHi) < 0.5 ? 1. : 0.;
  float y = position.y; float sc = hide * (1. + hi * 0.12);
  float sway = iAnim.y * uMotion * sin(uTime * 1.55 + iAnim.x);
  float shear = (sway + iTint.w) * y * y;
  float breathe = 1.0 + uMotion * iAnim.y * 1.8 * sin(uTime * 1.05 + iAnim.x * 0.7);
  float bob = iAnim.w * uMotion * sin(uTime * 1.2 + iAnim.x);
  float bump = 0.;
  for (int i = 0; i < 8; i++) {
    if (abs(iMisc.x - uBumpId[i]) < 0.5) bump = sin(clamp(uBumpAge[i], 0., 1.) * 3.14159) * 0.4;
  }
  float lean = uMotion * uWind * y * y * (0.16 + iAnim.y * 3.5) * iSize.y;
  lean = min(lean, iSize.y * 0.45);
  vec3 wp = iPos + right * ((position.x * iSize.x * breathe + shear * iSize.y) * sc) + vec3(0., y * iSize.y * sc * breathe * (1. - 0.22 * iTint.w) + iAnim.z + bob + bump, 0.);
  wp.x += uWindDir.x * lean; wp.z += uWindDir.y * lean;
  vec4 mv = viewMatrix * vec4(wp, 1.); gl_Position = projectionMatrix * mv;
  // Fade from the root, not each vertex. A close or leaned billboard used to interpolate
  // fade across the quad, which tore the atlas into a huge stitched fragment and left its shadow behind.
  vec4 mvRoot = viewMatrix * vec4(iPos + vec3(0., iAnim.z, 0.), 1.);
  // Subtract half the billboard so the whole sprite fades before a corner can clip the near plane or smear on the ground.
  vFog = -mvRoot.z - max(iSize.x, iSize.y) * 0.55;
  vH = iSize.y; vUv = iRect.xy + uv * iRect.zw; vLocal = uv; vTint = iTint.rgb; vHi = hi; vBlob = iRect.z <= 0. ? 1. : 0.; vNightOk = iMisc.y;
}`;
const FS = `
uniform sampler2D uDay; uniform sampler2D uNightTex; uniform float uNight, uLight, uTime, uFogNear, uFogFar, uUnder; uniform vec3 uFog;
varying vec2 vUv; varying vec2 vLocal; varying vec3 vTint; varying float vFog; varying float vHi; varying float vBlob; varying float vNightOk; varying float vH;
float worldFog(float dist, float near, float far){ float t = clamp((dist - near) / max(far - near, 0.001), 0.0, 1.0); t = t * t * (3.0 - 1.4 * t); return clamp(t, 0.0, 1.0); }
void main(){
  vec4 c; bool nt = uNight > 0.5 && vNightOk > 0.5;
  if (vBlob > 0.5) discard; // no art: stay invisible — never a placeholder sphere
  c = nt ? texture2D(uNightTex, vUv) : texture2D(uDay, vUv); if (c.a < 0.5) discard;
  // Fade only when a sprite would clip the lens (a couple of metres from the camera).
  // The old 4.8–9.2 start made mid-field plots look like empty dirt while the horizon stayed full.
  float near0 = uUnder > 0.5 ? 0.25 : (1.35 + vH * 0.3);
  float near1 = uUnder > 0.5 ? 1.15 : (2.7 + vH * 0.55);
  float fade = smoothstep(near0, near1, vFog);
  fade *= fade;
  if (fade < 0.08) discard;
  c.rgb *= vTint * (nt ? 1. : uLight);
  c.rgb += vHi * vec3(0.28, 0.24, 0.08) * (0.55 + 0.45 * sin(uTime * 6.));
  vec3 rgb = mix(c.rgb, uFog, worldFog(vFog, uFogNear, uFogFar));
  // Premultiplied alpha so a mid-fade sprite doesn't sit as a grey film on the sky.
  gl_FragColor = vec4(rgb * fade, fade);
}`;
function buildPockets() {
  const { L, scene } = W, now = Date.now(), byId = W.app.byId(), names = W.app.traitNames();
  if (!W.meshes) {
    W.meshes = {}; const base = new THREE.PlaneGeometry(1, 1); base.translate(0, 0.5, 0);
    for (const s of ['seed', 'plant', 'reveal']) {
      const at = W.atl?.[s], mat = new THREE.ShaderMaterial({ vertexShader: VS, fragmentShader: FS, transparent: true, premultipliedAlpha: true, depthWrite: true, uniforms: { ...W.common, uDay: { value: at?.d || null }, uNightTex: { value: at?.n || null } } });
      const g = new THREE.InstancedBufferGeometry(); g.index = base.index.clone(); g.setAttribute('position', base.attributes.position.clone()); g.setAttribute('uv', base.attributes.uv.clone()); // own copies, so disposing one never frees the others
      const m = new THREE.Mesh(g, mat); m.frustumCulled = false; scene.add(m); W.meshes[s] = m;
    }
    W.moId = new Float32Array(SUPPLY); W.moPad = new Float32Array(SUPPLY); W.moH = new Float32Array(SUPPLY); W.moundIds = W.moId;
    const moMat = new THREE.ShaderMaterial({
      toneMapped: false,
      uniforms: { uHide: W.common.uHide, uUnder: W.common.uUnder, uLight: W.common.uLight },
      vertexShader: `uniform float uHide;
attribute float iMoId; attribute float iMoPad; attribute float iMoH;
varying float vFog; varying float vH; varying float vHide; varying float vLit;
void main(){
  vH = iMoH; vHide = abs(iMoId - uHide) < 0.5 ? 1. : 0.;
  vLit = max(0.35, dot(normalize(normalMatrix * normal), vec3(0.25, 0.9, 0.3)));
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  vec4 mvRoot = modelViewMatrix * vec4(0.0, 0.1, 0.0, 1.0);
  vFog = -mvRoot.z - iMoPad;
  gl_Position = projectionMatrix * mv;
}`,
      fragmentShader: `uniform float uUnder, uLight;
varying float vFog; varying float vH; varying float vHide; varying float vLit;
void main(){
  if (vHide > 0.5) discard;
  float near0 = uUnder > 0.5 ? 0.25 : (1.35 + vH * 0.3);
  float near1 = uUnder > 0.5 ? 1.15 : (2.7 + vH * 0.55);
  float fade = smoothstep(near0, near1, vFog);
  fade *= fade;
  if (fade < 0.08) discard;
  vec3 col = vec3(0.42, 0.27, 0.16) * (0.55 + 0.45 * vLit) * max(uLight, 0.65);
  gl_FragColor = vec4(col, 1.0);
}`
    });
    const moGeo = new THREE.SphereGeometry(0.5, 6, 2, 0, Math.PI * 2, 0, Math.PI / 2);
    moGeo.setAttribute('iMoId', new THREE.InstancedBufferAttribute(W.moId, 1));
    moGeo.setAttribute('iMoPad', new THREE.InstancedBufferAttribute(W.moPad, 1));
    moGeo.setAttribute('iMoH', new THREE.InstancedBufferAttribute(W.moH, 1));
    W.mound = new THREE.InstancedMesh(moGeo, moMat, SUPPLY); W.mound.frustumCulled = false; scene.add(W.mound);
    W.shId = new Float32Array(SUPPLY); W.shH = new Float32Array(SUPPLY); W.shPad = new Float32Array(SUPPLY); W.shY = new Float32Array(SUPPLY);
    const shMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, toneMapped: false,
      uniforms: { uMap: { value: W.shadowTex }, uHide: W.common.uHide, uUnder: W.common.uUnder },
      vertexShader: `uniform float uHide;
attribute float iShId; attribute float iShH; attribute float iShPad; attribute float iShY;
varying vec2 vUv; varying float vFog; varying float vH; varying float vHide;
void main(){
  vUv = uv; vH = iShH; vHide = abs(iShId - uHide) < 0.5 ? 1. : 0.;
  vec4 mv = modelViewMatrix * vec4(position, 1.0);
  // Same fade origin and size pad as the sprite, so a shadow never outlives its plant.
  vec4 mvRoot = modelViewMatrix * vec4(0.0, iShY - 0.13, 0.0, 1.0);
  vFog = -mvRoot.z - iShPad;
  gl_Position = projectionMatrix * mv;
}`,
      fragmentShader: `uniform sampler2D uMap; uniform float uUnder;
varying vec2 vUv; varying float vFog; varying float vH; varying float vHide;
void main(){
  if (vHide > 0.5) discard;
  float near0 = uUnder > 0.5 ? 0.25 : (1.35 + vH * 0.3);
  float near1 = uUnder > 0.5 ? 1.15 : (2.7 + vH * 0.55);
  float fade = smoothstep(near0, near1, vFog);
  fade *= fade;
  if (fade < 0.08) discard;
  vec4 c = texture2D(uMap, vUv);
  float a = c.a * fade;
  if (a < 0.04) discard;
  gl_FragColor = vec4(c.rgb, a);
}`
    });
    const shGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    shGeo.setAttribute('iShId', new THREE.InstancedBufferAttribute(W.shId, 1));
    shGeo.setAttribute('iShH', new THREE.InstancedBufferAttribute(W.shH, 1));
    shGeo.setAttribute('iShPad', new THREE.InstancedBufferAttribute(W.shPad, 1));
    shGeo.setAttribute('iShY', new THREE.InstancedBufferAttribute(W.shY, 1));
    W.shadow = new THREE.InstancedMesh(shGeo, shMat, SUPPLY); W.shadow.frustumCulled = false; W.shadow.renderOrder = 1; scene.add(W.shadow);
    W.drop = new THREE.InstancedMesh(new THREE.OctahedronGeometry(0.16, 0), new THREE.MeshLambertMaterial({ color: 0x59b8ff, emissive: 0x1a5aa0 }), SUPPLY); W.drop.frustumCulled = false; scene.add(W.drop);
  }
  // remove old pocket entries from the spatial hash, then re-add (stages and clocks change over time)
  if (W.pk) for (const c of W.pk.values()) { const a = W.hashT.get(hkey(c.x, c.z)); if (a) { const i = a.indexOf(c); if (i >= 0) a.splice(i, 1); } }
  W.pk = new Map();
  const lists = { seed: [], plant: [], reveal: [] };
  for (const p of byId.values()) {
    if (!L.pos.get(p.i)) continue;
    const hit = atlasHit(p);
    if (hit) lists[hit.seg].push(p);
  }
  const o = new THREE.Object3D(); let nm = 0, ns = 0, nd = 0;
  for (const s of ['seed', 'plant', 'reveal']) {
    const list = lists[s], n = list.length, at = W.atl?.[s], sg = at?.sg, mesh = W.meshes[s];
    if (!at?.d || !mesh) { if (mesh) { mesh.visible = false; if (mesh.geometry) mesh.geometry.instanceCount = 0; } continue; }
    mesh.visible = true;
    const P = new Float32Array(n * 3), R = new Float32Array(n * 4), S = new Float32Array(n * 2), A = new Float32Array(n * 4), T = new Float32Array(n * 4), X = new Float32Array(n * 2);
    const texImg = at?.d?.image, tw = texImg?.naturalWidth || texImg?.width || 0, th = texImg?.naturalHeight || texImg?.height || 0;
    let written = 0;
    list.forEach((p) => {
      const q = L.pos.get(p.i), st = stateOf(p, now), hit = atlasHit(p), cell = hit?.cell, use = hit?.sg || sg, ph = (hash32(p.i) % 6283) / 1000;
      // Cell UVs must be divided by the same atlas the cell was packed in — and that atlas must match the bound texture.
      if (!cell || !use || !(use.w > 0) || !(use.h > 0)) return;
      if (tw && th && (tw !== use.w || th !== use.h)) return;
      const [x, y, cw, ch] = cell;
      if (!at?.fallback && (!(cw > 0) || !(ch > 0) || x < 0 || y < 0 || x + cw > use.w + 0.5 || y + ch > use.h + 0.5)) return;
      const i = written;
      if (at?.fallback) {
        R.set([0.04, 0.04, 0.92, 0.92], i * 4);
      } else {
        R.set([(x + 0.02) / use.w, 1 - (y + ch - 0.02) / use.h, (cw - 0.04) / use.w, (ch - 0.04) / use.h], i * 4);
      }
      const sc = SCALE[p.seg] || SCALE[hit?.seg] || SCALE[s];
      const w = at?.fallback ? (s === 'seed' ? 0.9 : 1.15) : cw * sc;
      const h = at?.fallback ? (s === 'seed' ? 1.0 : 1.35) : ch * sc;
      const live = p.seg, hover = live === 'seed' ? 0.1 : live === 'reveal' ? 0.9 + (styleFor(p, names).hover || 1) * 0.5 : 0.05, bob = live === 'reveal' ? 0.22 : 0;
      P.set([q.x, 0, q.z], i * 3); S.set([w, h], i * 2);
      A.set([ph, st.k === 'healthy' ? 0.05 : st.k === 'fading' ? 0.035 : st.k === 'wilting' ? 0.02 : live === 'reveal' ? 0.03 : 0, hover, bob], i * 4);
      const tint = TINT[st.k] || TINT.healthy, droop = st.k === 'fading' ? 0.12 : st.k === 'wilting' ? 0.28 : st.k === 'withered' ? 0.42 : 0;
      T.set([tint[0], tint[1], tint[2], droop], i * 4); X.set([p.i, cell && cell[5] ? 1 : 0], i * 2);
      const entry = { x: q.x, z: q.z, r: live === 'seed' ? 0.38 : 0.5, id: p.i, seg: live, h, top: hover + h, ph, hover, bob, pocket: true, solid: live !== 'reveal' };
      W.pk.set(p.i, entry); const k = hkey(q.x, q.z); let arr = W.hashT.get(k); if (!arr) W.hashT.set(k, arr = []); arr.push(entry);
      if (live === 'seed') { o.position.set(q.x, 0, q.z); o.scale.set(1.05, 0.5, 1.05); o.rotation.set(0, ph, 0); o.updateMatrix(); if (W.moId) { W.moId[nm] = p.i; W.moPad[nm] = Math.max(w, h) * 0.55; W.moH[nm] = h; } W.mound.setMatrixAt(nm++, o.matrix); }
      const sh = live === 'reveal' ? 1.1 : live === 'seed' ? 1.2 : 1.35; o.position.set(q.x, 0.13, q.z); o.scale.set(sh, 1, sh * 0.8); o.rotation.set(0, 0, 0); o.updateMatrix(); W.shadow.setMatrixAt(ns, o.matrix);
      if (W.shId) { W.shId[ns] = p.i; W.shH[ns] = h; W.shPad[ns] = Math.max(w, h) * 0.55; W.shY[ns] = hover; }
      ns++;
      if (st.k === 'wilting') { o.position.set(q.x, hover + h + 0.4, q.z); o.scale.set(1, 1.5, 1); o.updateMatrix(); W.drop.setMatrixAt(nd++, o.matrix); }
      written++;
    });
    const g = mesh.geometry, specs = [['iPos', P.subarray(0, written * 3), 3], ['iRect', R.subarray(0, written * 4), 4], ['iSize', S.subarray(0, written * 2), 2], ['iAnim', A.subarray(0, written * 4), 4], ['iTint', T.subarray(0, written * 4), 4], ['iMisc', X.subarray(0, written * 2), 2]];
    // reuse GPU buffers when the count is unchanged (this runs every minute); otherwise free only instance attrs — never dispose the base position/uv/index
    if (specs.every(([k, arr]) => g.attributes[k]?.array.length === arr.length)) { for (const [k, arr] of specs) { g.attributes[k].array.set(arr); g.attributes[k].needsUpdate = true; } }
    else {
      for (const k of ['iPos', 'iRect', 'iSize', 'iAnim', 'iTint', 'iMisc']) { const a = g.attributes[k]; if (a) { g.deleteAttribute(k); a.dispose?.(); } }
      for (const [k, arr, sz] of specs) g.setAttribute(k, new THREE.InstancedBufferAttribute(arr, sz));
    }
    g.instanceCount = written; mesh.visible = written > 0;
    if (at) { mesh.material.uniforms.uDay.value = at.d; mesh.material.uniforms.uNightTex.value = at.n; }
  }
  W.mound.count = nm; W.mound.instanceMatrix.needsUpdate = true; if (W.mound.geometry.attributes.iMoId) { W.mound.geometry.attributes.iMoId.needsUpdate = true; W.mound.geometry.attributes.iMoPad.needsUpdate = true; W.mound.geometry.attributes.iMoH.needsUpdate = true; } W.shadow.count = ns; W.shadow.instanceMatrix.needsUpdate = true; W.drop.count = nd; W.drop.instanceMatrix.needsUpdate = true; syncHiddenMound();
  if (W.shadow?.geometry?.attributes?.iShId) {
    W.shadow.geometry.attributes.iShId.needsUpdate = true;
    W.shadow.geometry.attributes.iShH.needsUpdate = true;
    if (W.shadow.geometry.attributes.iShPad) W.shadow.geometry.attributes.iShPad.needsUpdate = true;
    if (W.shadow.geometry.attributes.iShY) W.shadow.geometry.attributes.iShY.needsUpdate = true;
  }
}
function syncHiddenMound() {
  if (!W?.mound || !W.moundIds) return;
  const hideId = W.common?.uHide?.value ?? W.pid ?? -1;
  const o = new THREE.Object3D();
  const m = new THREE.Matrix4();
  for (let i = 0; i < (W.mound.count || 0); i++) {
    W.mound.getMatrixAt(i, m);
    m.decompose(o.position, o.quaternion, o.scale);
    if (W.moundIds[i] === hideId) o.scale.set(0, 0, 0);
    else o.scale.set(1.05, 0.5, 1.05);
    o.updateMatrix();
    W.mound.setMatrixAt(i, o.matrix);
  }
  W.mound.instanceMatrix.needsUpdate = true;
}

// ---------------- the roaming Pocket ----------------
function setPlayer(params) {
  const start = $('.wd-start', W.root), byId = W.app.byId();
  if (params.mode === 'pocket') {
    const p = Number.isInteger(params.id) ? byId.get(params.id) : null;
    if (!p) { showStart(Number.isInteger(params.id) ? `There is no Pocket #${params.id}. Pick a number from 1 to 2,500.` : 'That link does not look right. Type a Pocket number from 1 to 2,500.'); return; }
    if (W.pid === p.i && W.player) { start.hidden = true; if (params.view) { if (W.intro) finishIntro(true); if (W.tour) finishTour(true); applyView(params.view); } consumeViewHash(); return; }
    resetOverlays();
    const fromForm = W.mode === 'form' || !W.player;
    const keepDig = !fromForm && W.player?.p?.seg === 'seed' && p.seg === 'seed';
    W.pid = p.i; W.mode = 'pocket'; start.hidden = true; closeCard(); findMenu(false); W.flyBias = 0; W.flyHold = 0; W.sit = null; W.idle = 0;
    ['c', 'z', ' ', 'r'].forEach((k) => W.keys.delete(k));
    if (!keepDig) { W.depth = 0; W.burrowArmed = false; }
    makePlayer(p); const doIntro = fromForm && W.motion && !params.view && startIntro(); spawnAt(p.i, fromForm && W.motion && !params.view && !doIntro); rememberPocket(p.i); rememberRecent(p.i); if (params.view) applyView(params.view); refreshYou(); help(); flyUI(); applyUnderLook(); updatePlot(); maybeStartMp();
    if (!W.meshes) boot(true, 'Almost ready…');
  } else if (params.mode === 'explore') {
    if (W.mode === 'explore' && W.player) { start.hidden = true; if (params.view) { if (W.intro) finishIntro(true); if (W.tour) finishTour(true); applyView(params.view); } consumeViewHash(); return; }
    resetOverlays();
    const fromForm = W.mode === 'form' || !W.player;
    W.pid = null; W.mode = 'explore'; start.hidden = true; closeCard(); findMenu(false); W.flyBias = 0; W.flyHold = 0; W.hover = 0; W.depth = 0; W.burrowArmed = false; makePlayer(null); flyUI(); applyUnderLook();
    const L = W.L; W.pos.set(L.pond.x + POND_R + 2.5, L.pond.z); W.vel.set(0, 0); W.yaw = Math.PI / 2; W.pitch = W.size.w < W.size.h ? 0.5 : 0.42; W.dist = W.size.w < W.size.h ? 10 : 8; W.hover = 0;
    if (fromForm && W.motion && !params.view && startIntro()) { /* cinematic intro */ } else if (fromForm && W.motion && !params.view) W.flyIn = 0.9; else snapCam();
    if (params.view) applyView(params.view);
    refreshYou(); help(); updatePlot(); stopMp();
    if (!W.meshes) boot(true, 'Almost ready…');
  } else showStart(params.msg);
  W.common.uHide.value = W.pid ?? -1; syncHiddenMound(); W.plotKey = null; W.labKey = null; W.root.classList.toggle('form', W.mode === 'form');
  if (W.mode === 'pocket' || W.mode === 'explore') consumeViewHash();
  maybeEnterMemorialQuery();
}
function showStart(msg) {
  resetOverlays(); stopMp();
  W.mode = 'form'; W.pid = null; W.common.uHide.value = -1; syncHiddenMound(); if (W.player) { W.scene.remove(W.player.root); W.player.dispose(); W.player = null; }
  $('.wd-you', W.root).hidden = true; $('.wd-plot', W.root).hidden = true; flyUI(); sitUI(); boot(false);
  const hh = $('.wd-help', W.root); if (hh) { hh.classList.add('gone'); hh.textContent = ''; } W.root.classList.add('hint-gone'); clearTimeout(W.helpT);
  const s = $('.wd-start', W.root);
  s.innerHTML = `<div class="wd-panel"><p class="wd-eye">Unofficial garden</p><h2>Pocket World</h2><p class="wd-sub">A free 3D garden of all 2,500 Pockets, grouped into plots by wallet. Type a Pocket number, or paste a 0x wallet, to roam as that Pocket. Each kind moves in its own way. No sign-in.</p>
    ${playChoiceHtml()}
    <form class="wd-pick"><input type="text" autocomplete="off" spellcheck="false" maxlength="42" placeholder="Pocket number or 0x wallet" aria-label="Pocket number or wallet"><button type="submit" class="wd-btn">Roam</button></form>
    <p class="wd-err" role="alert"></p>
    <div class="wd-row"><a class="wd-btn alt" href="#/world/1" data-rand>Surprise me</a><a class="wd-btn alt" href="#/world/explore">Just look around</a></div>
    <p class="wd-fine">${coarse() ? 'Hold the stick to walk, drag to look, pinch to zoom, and tap the map to jump.' : 'WASD to walk · drag to look · scroll to zoom. On a phone, a stick appears in the corner.'}</p>
    <p class="wd-retry" hidden></p></div>`;
  $('.wd-err', s).textContent = msg || ''; s.hidden = false;
  pruneSavedIds(); const last = lastPocket(), lp = last && W.app.byId().get(last);
  if (lp) {
    const a = document.createElement('a'); a.className = 'wd-btn'; a.href = `#/world/${lp.i}`;
    const who = lp.s?.name || lp.kind || (lp.seg === 'reveal' ? 'Spirit' : lp.seg === 'plant' ? 'Plant' : 'Seed');
    a.textContent = `Continue as #${lp.i} · ${who}`;
    $('.wd-row', s).prepend(a);
  }
  $('[data-rand]', s).addEventListener('click', (e) => { e.preventDefault(); location.hash = `#/world/${1 + Math.floor(Math.random() * SUPPLY)}`; });
  const rec = recentIds().filter((id) => id !== last);
  if (rec.length) {
    const row = document.createElement('p'); row.className = 'wd-recent'; row.innerHTML = '<span>Recent</span>' + rec.map((id) => `<a href="#/world/${id}">#${id}</a>`).join('');
    $('.wd-pick', s).after(row);
  }
  const pickIn = $('input', s);
  pickIn?.addEventListener('input', () => fillSuggest(pickIn, true));
  pickIn?.addEventListener('focus', () => fillSuggest(pickIn, true));
  $('.wd-pick', s).addEventListener('submit', (e) => { e.preventDefault(); if (pickHighlightedSuggest()) return; const found = resolveGo(pickIn.value); if (found.id) { hideSuggest(); location.hash = `#/world/${found.id}`; } else { $('.wd-err', s).textContent = found.error || 'Type a Pocket number, or paste a 0x wallet.'; pickIn.focus(); } });
  if (!coarse()) setTimeout(() => pickIn?.focus({ preventScroll: true }), 50);
  bindPlayChoice(s);
  showLiveRetry();
}
function showLiveRetry() {
  const s = $('.wd-start', W?.root); const r = s && !s.hidden && $('.wd-retry', s);
  if (!r) return;
  if (W.liveOk !== false) { r.hidden = true; r.innerHTML = ''; return; }
  r.hidden = false;
  r.innerHTML = 'Live owners could not be refreshed, so plots use the latest snapshot. <button type="button" class="wd-mini" data-retry>Try again</button>';
  $('[data-retry]', r).addEventListener('click', () => location.reload());
}
function help() {
  if (W.intro || W.tour || W.cine) return;
  const h = $('.wd-help', W.root), fl = W.player?.style?.mode === 'float', seed = isSeed();
  let first = false;
  try { first = !localStorage.getItem('world:seen'); if (first) localStorage.setItem('world:seen', '1'); } catch {}
  if (first && W.pid) h.textContent = coarse() ? 'This is your Pocket. Hold the stick to walk, drag to look.' : 'This is your Pocket. WASD to walk, drag to look.';
  else if (coarse()) h.textContent = fl ? 'Hold the stick to glide · ▲▼ to climb' : seed ? '▼ burrows, ▲ surfaces · drag to look' : 'Hold the stick to walk · drag to look · tap the map to jump';
  else h.textContent = fl ? 'WASD to glide · Space to climb · C to descend' : seed ? 'C to burrow · Space to surface · V resets the camera' : 'WASD to walk · drag to look · V resets the camera';
  h.classList.remove('gone'); W.root.classList.remove('hint-gone'); clearTimeout(W.helpT); const hr = W.root; W.helpT = setTimeout(() => { h.classList.add('gone'); hr.classList.add('hint-gone'); }, first ? (coarse() ? 8000 : 6000) : 5000);
}
const VISITOR = { mode: 'walk', key: 'hop', label: 'hop', desc: 'springy little hops', by: 'a watering can', speed: 1.05, k: 2.0, amp: 1, freq: 1 };
function makePlayer(p) {
  if (W.player) { W.scene.remove(W.player.root); W.player.dispose(); W.player = null; }
  const root = new THREE.Group(), face = new THREE.Group(), body = new THREE.Group(); root.add(face); face.add(body);
  let mesh, h = 1.4; const disp = [];
  const style = p ? styleFor(p, W.app.traitNames()) : VISITOR;
  const hit = p && atlasHit(p), at = hit?.at, cell = hit?.cell;
  const heroTex = (() => {
    if (!p || !cell || !at || !hit?.sg) return null;
    const sg = hit.sg, night = W.night && cell[5];
    const src = night && texOk(at.n, sg) ? at.n : (texOk(at.d, sg) ? at.d : null);
    return src;
  })();
  if (heroTex) {
    const [x, y, cw, ch] = cell, sg = hit.sg, t = heroTex.clone();
    t.colorSpace = THREE.SRGBColorSpace; t.offset.set(0, 0); t.repeat.set(1, 1); t.needsUpdate = true; disp.push(t);
    let k = SCALE[p.seg] * (p.seg === 'reveal' ? 1.25 : 1.3);
    if (p.seg === 'seed') k = Math.max(k, 0.1);
    h = Math.max(ch * k, p.seg === 'seed' ? 1.25 : 1.1);
    const g = new THREE.PlaneGeometry(1, 1); g.translate(0, 0.5, 0);
    const u0 = (x + 0.02) / sg.w, v0 = 1 - (y + ch - 0.02) / sg.h, uw = (cw - 0.04) / sg.w, vh = (ch - 0.04) / sg.h;
    const uv = g.attributes.uv;
    for (let i = 0; i < uv.count; i++) uv.setXY(i, u0 + uv.getX(i) * uw, v0 + uv.getY(i) * vh);
    uv.needsUpdate = true;
    const tint = TINT[stateOf(p).k] || [1, 1, 1]; const mat = new THREE.MeshBasicMaterial({ map: t, alphaTest: 0.08, transparent: true, side: THREE.DoubleSide, depthTest: false, depthWrite: false, color: new THREE.Color().setRGB(tint[0], tint[1], tint[2]) }); disp.push(g, mat);
    mesh = new THREE.Mesh(g, mat); mesh.scale.set(Math.max(cw * k, 1.15), h, 1); mesh.renderOrder = 8; mesh.frustumCulled = false;
  } else if (p) {
    const col = p.seg === 'reveal' ? 0xe6e2ff : p.seg === 'plant' ? 0x6cc04a : 0x9a6a3e;
    const g = p.seg === 'reveal'
      ? merge([{ g: new THREE.ConeGeometry(0.38, 0.95, 6), c: col, m: M4(0, 0.55, 0) }, { g: new THREE.OctahedronGeometry(0.16, 0), c: 0xf1ecff, m: M4(0, 1.05, 0) }])
      : p.seg === 'plant'
      ? merge([{ g: new THREE.CylinderGeometry(0.06, 0.08, 0.36, 5), c: 0x6a4a28, m: M4(0, 0.18, 0) }, { g: new THREE.ConeGeometry(0.44, 0.78, 5), c: col, m: M4(0, 0.72, 0) }])
      : merge([{ g: new THREE.OctahedronGeometry(0.28, 0), c: col, m: M4(0, 0.28, 0) }, { g: new THREE.ConeGeometry(0.16, 0.22, 4), c: 0x7a5a3c, m: M4(0, 0.52, 0) }]);
    const mat = new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, depthTest: false, depthWrite: false }); disp.push(g, mat); mesh = new THREE.Mesh(g, mat); mesh.renderOrder = 8; mesh.frustumCulled = false; h = p.seg === 'seed' ? 1.35 : 1.4; if (p.seg === 'seed') mesh.scale.setScalar(1.7);
  } else { // visitor: a little watering can
    const spout = new THREE.Matrix4().makeRotationZ(-0.9); spout.setPosition(0.62, 0.62, 0);
    const g = merge([{ g: new THREE.CylinderGeometry(0.42, 0.48, 0.7, 10), c: 0x4fb3a6, m: M4(0, 0.35, 0) }, { g: new THREE.CylinderGeometry(0.05, 0.09, 0.75, 6), c: 0x3f9488, m: spout }, { g: new THREE.TorusGeometry(0.26, 0.05, 5, 10, Math.PI), c: 0x3f9488, m: M4(-0.05, 0.72, 0) }, { g: new THREE.CylinderGeometry(0.43, 0.43, 0.06, 10), c: 0x6fd0c2, m: M4(0, 0.72, 0) }]);
    const mat = withProx(new THREE.MeshBasicMaterial({ vertexColors: true, toneMapped: false, depthTest: false })); disp.push(g, mat); mesh = new THREE.Mesh(g, mat); mesh.renderOrder = 3; h = 1.0;
  }
  const pivotC = style.mode === 'float' || style.key === 'roll' || style.key === 'tumble';
  if (pivotC) mesh.position.y -= h / 2;
  body.add(mesh);
  let glow = null;
  if (style.mode === 'float') { const gm = new THREE.SpriteMaterial({ map: W.glowTex, color: new THREE.Color(style.trail || '#cfd6ff'), transparent: true, opacity: style.glow ? 0.7 : 0.4, depthWrite: false, blending: THREE.AdditiveBlending }); glow = new THREE.Sprite(gm); glow.scale.set(h * 1.6, h * 1.6, 1); glow.renderOrder = 2; body.add(glow); disp.push(gm); }
  const shW = p ? 1.3 : 0.7, shD = p ? 1.1 : 0.55;
  const shM = new THREE.MeshBasicMaterial({ map: W.shadowTex, transparent: true, depthWrite: false }), shG = new THREE.PlaneGeometry(shW, shD).rotateX(-Math.PI / 2), sh = new THREE.Mesh(shG, shM); sh.position.y = 0.14; sh.renderOrder = 1; root.add(sh); disp.push(shM, shG);
  let youRing = null;
  if (p) {
    const rm = new THREE.MeshBasicMaterial({ color: 0xffe187, transparent: true, opacity: 0.9, depthWrite: false, side: THREE.DoubleSide });
    youRing = new THREE.Mesh(new THREE.RingGeometry(0.42, 0.58, 24).rotateX(-Math.PI / 2), rm);
    youRing.position.y = 0.16; youRing.renderOrder = 5; root.add(youRing); disp.push(rm, youRing.geometry);
  }
  W.scene.add(root);
  W.player = { root, face, body, mesh, h, pivotC, style, glow, sh, youRing, billboard: !!heroTex, p, a: { ph: 0, dist: 0, spin: 0, roll: 0, face: 1, inWater: false }, m: 0, dispose: () => disp.forEach((d) => d.dispose()) };
}
function applyHeroCam() {
  if (!W) return;
  const q = W.pid && W.L?.pos.get(W.pid), L = W.L;
  const phone = !!(W.size && W.size.w < W.size.h);
  const fl = W.player?.style?.mode === 'float';
  if (q && L) W.yaw = Math.atan2(q.x - L.pond.x, q.z - L.pond.z) + 0.42;
  const h = skyHour();
  const day = smooth(5.2, 7, h) * (1 - smooth(17.6, 19.4, h));
  const dusk = Math.max(0, 1 - Math.abs(h - 6.3) / 1.15, 1 - Math.abs(h - 18.45) / 1.2);
  const night = day < 0.4;
  if (night) { W.pitch = (phone ? 0.34 : 0.28) + (fl ? 0.05 : 0); W.dist = (phone ? 10.2 : 8.8) + (fl ? 1.2 : 0); }
  else if (dusk > 0.3) { W.pitch = (phone ? 0.38 : 0.32) + (fl ? 0.05 : 0); W.dist = (phone ? 11.0 : 9.4) + (fl ? 1.2 : 0); }
  else { W.pitch = (phone ? 0.44 : 0.36) + (fl ? 0.06 : 0); W.dist = (phone ? 10.6 : 8.8) + (fl ? 1.3 : 0); }
  W.dist = clampZoom(W.dist);
}
function spawnAt(id, flyIn) {
  const q = W.L.pos.get(id); if (!q || !W.player) return;
  W.pos.set(q.x, q.z); W.vel.set(0, 0);
  const fl = W.player.style.mode === 'float';
  W.flyBias = 0;
  if (fl) { W.depth = 0; W.hover = clearanceAt(q.x, q.z, 0); }
  else if (isSeed()) { W.hover = 0; if ((W.depth || 0) > 0.2 && pondDist(q.x, q.z) < POND_R + 0.8) W.depth = 0; }
  else { W.depth = 0; W.hover = 0; }
  applyHeroCam();
  flyUI();
  if (flyIn) W.flyIn = 0.9; else snapCam();
}
function snapCam() {
  const g = heightAt(W.pos.x, W.pos.y);
  const close = burrowing() ? 0 : 1 - smooth(2.3, 7.6, W.dist || 8);
  const y = W.player?.style?.mode === 'float' ? 1.55 + W.hover * 0.88 : burrowing() ? g - Math.min(Math.max(W.depth * 0.28, 0.35), 0.65) : 1.15 + g + close * 0.32;
  W.camT.set(W.pos.x, y, W.pos.y); W.distCur = W.dist; placeCam(1);
}
function refreshYou() {
  const el = $('.wd-you', W.root); if (W.mode === 'form') { el.hidden = true; return; }
  if (W.mode === 'explore') { el.innerHTML = '<span class="wd-th can" aria-hidden="true">🚿</span><div><b>Visitor</b><small class="l2">Moves: hop · you are a little watering can</small></div><a class="wd-mini" href="#/world">Roam as a Pocket</a>'; el.hidden = false; return; }
  const p = W.app.byId().get(W.pid); if (!p) return; const s = styleFor(p, W.app.traitNames()); if (W.player) W.player.style = s;
  const st = stateOf(p), name = p.seg === 'reveal' ? (p.s?.name || 'A spirit') : (p.kind ? `${p.kind} ${p.seg === 'seed' ? 'seed' : 'plant'}` : STAGE_NAME[p.seg]);
  const line = p.seg === 'plant' ? (st.left != null ? (st.left > 0 ? `${timeLeft(st.left)} on its clock` : 'Past its 72h clock') : 'Plant') : p.seg === 'reveal' ? (p.rk != null ? `Spirit rank #${p.rk.toLocaleString('en-US')}` : 'Spirit') : 'Still in the soil';
  el.innerHTML = `${thumbHTML(p, 2)}<div><b></b><small class="l1"></small><small class="l2"></small></div><button class="wd-mini" type="button" data-info>Info</button>`;
  $('b', el).textContent = `#${p.i} · ${name}`; $('.l1', el).textContent = line;
  const dug = p.seg === 'seed' && burrowing();
  $('.l2', el).textContent = dug ? '🌱 Underground · roaming under the garden'
    : s.mode === 'float' ? `☁️ Floating · ${s.label} · ${s.desc}`
    : p.seg === 'seed' ? `Moves: ${s.label} · ${s.desc} · ▼ to burrow`
    : `Moves: ${s.label} · ${s.desc}${s.thirsty ? ' (slower, it is thirsty)' : ''}`;
  el.classList.toggle('is-float', s.mode === 'float' && !dug);
  el.classList.toggle('is-under', dug);
  $('[data-info]', el).addEventListener('click', () => openCard(p.i));
  el.hidden = false;
}

// ---------------- UI binding ----------------
function loadWalk(w = W) {
  if (!w) return;
  try {
    const o = JSON.parse(localStorage.getItem('world:walk') || '{}');
    const m = Number(o?.m); w.walked = Number.isFinite(m) && m > 0 ? Math.min(m, 1e8) : 0;
    w.visited = new Set(Array.isArray(o?.p) ? o.p.filter((x) => typeof x === 'string' && x.length < 64).slice(-400) : []);
  } catch { w.walked = 0; w.visited = new Set(); }
}
function saveWalk(w = W) {
  if (!w) return;
  try { localStorage.setItem('world:walk', JSON.stringify({ m: Math.round(w.walked || 0), p: [...(w.visited || [])].slice(-400) })); } catch {}
}
function wxBtn() {
  const b = $('.wd-wx', W?.root); if (!b) return;
  const rain = W.wx === 'rain';
  b.textContent = rain ? '🌧' : '🌤';
  b.setAttribute('aria-label', rain ? 'Light rain. Tap for clear' : 'Clear weather. Tap for light rain');
  b.classList.toggle('on', rain);
}
function setWeather(wx) {
  W.wx = wx === 'rain' ? 'rain' : 'clear';
  try { localStorage.setItem('world:wx', W.wx); } catch {}
  findMenu(false); wxBtn(); updateSky(true); haptic(8); toast(W.wx === 'rain' ? 'Light rain' : 'Clear skies');
}

function decoratePoster(src, w, theme) {
  try {
    const auto = theme || (w.night ? 'night' : ((w.skyDusk || 0) > 0.35 ? 'gold' : 'day'));
    const look = auto === 'night' ? { bg: '#12151f', ink: '#f3f5ff', sub: '#b7bed6', line: 'rgba(255,255,255,0.14)', mark: '#c5cce4' }
      : auto === 'gold' ? { bg: '#24180f', ink: '#ffe7b0', sub: '#e0bc78', line: 'rgba(255,214,140,0.22)', mark: '#f0d19a' }
      : { bg: '#f3eee4', ink: '#1c2916', sub: '#4a5c40', line: 'rgba(40,30,16,0.12)', mark: '#6a7a5c' };
    const pad = Math.max(22, Math.round(src.width * 0.032)), bar = Math.max(64, Math.round(src.height * 0.125));
    const out = document.createElement('canvas'); out.width = src.width + pad * 2; out.height = src.height + pad * 1.15 + bar;
    const g = out.getContext('2d');
    g.fillStyle = look.bg; g.fillRect(0, 0, out.width, out.height);
    g.strokeStyle = look.line; g.lineWidth = Math.max(1.5, pad * 0.1);
    g.strokeRect(pad * 0.42, pad * 0.42, out.width - pad * 0.84, out.height - pad * 0.84);
    g.drawImage(src, pad, pad);
    const pock = w.pid && w.app.byId().get(w.pid), names = w.app.traitNames();
    const title = pock ? `#${pock.i}    ${nameOf(pock, names) || 'Pocket'}` : 'Pocket World';
    const stage = !pock ? 'A garden of every Pocket' : pock.seg === 'reveal' ? 'Spirit' : pock.seg === 'plant' ? 'Plant' : 'Seed';
    const rar = pock ? rarityOf(pock) : '';
    const dusk = w.skyDusk || 0, h = skyHour();
    const phase = (w.skyDay ?? 1) < 0.4 ? 'night' : dusk > 0.3 ? (h < 12 ? 'dawn' : 'golden hour') : 'day';
    const sub = `${stage}${rar ? '  ·  ' + rar : ''}  ·  ${phase}`;
    const y0 = src.height + pad * 1.2;
    g.fillStyle = look.ink; g.font = `700 ${Math.round(bar * 0.32)}px Georgia, "Times New Roman", serif`; g.textBaseline = 'top';
    g.fillText(title, pad, y0, out.width - pad * 2 - Math.round(bar * 2.2));
    g.fillStyle = look.sub; g.font = `600 ${Math.round(bar * 0.2)}px ui-sans-serif, system-ui, sans-serif`;
    g.fillText(sub, pad, y0 + bar * 0.4, out.width - pad * 2 - Math.round(bar * 2.2));
    g.fillStyle = look.mark; g.textAlign = 'right';
    g.font = `700 ${Math.round(bar * 0.18)}px Georgia, "Times New Roman", serif`;
    g.fillText('Pocket World', out.width - pad, y0 + bar * 0.08);
    g.font = `600 ${Math.round(bar * 0.15)}px ui-sans-serif, system-ui, sans-serif`;
    g.fillStyle = look.sub;
    g.fillText('unofficial garden', out.width - pad, y0 + bar * 0.36);
    g.textAlign = 'left';
    return out;
  } catch { return src; }
}
function cropPhoto(src, tw, th) {
  const out = document.createElement('canvas'); out.width = tw; out.height = th;
  const g = out.getContext('2d');
  const s = Math.max(tw / src.width, th / src.height);
  const dw = src.width * s, dh = src.height * s;
  // Bias slightly down so the Pocket stays in a tall story/post crop.
  const ox = (tw - dw) / 2, oy = (th - dh) / 2 + dh * 0.06;
  g.drawImage(src, ox, oy, dw, dh);
  return out;
}
function composePhoto(raw, size, framed) {
  if (!raw) return null;
  let src = raw;
  if (size === 'post') src = cropPhoto(raw, ...CFG.PHOTO.post);
  else if (size === 'story') src = cropPhoto(raw, ...CFG.PHOTO.story);
  return framed ? decoratePoster(src, W) : src;
}
async function canvasBlob(cv) {
  return new Promise((ok) => { try { cv.toBlob((b) => ok(b), 'image/png'); } catch { ok(null); } });
}
async function photo() {
  const w = W;
  if (!w?.renderer || w.failed || w.mode === 'form' || w.photoBusy) return;
  w.photoBusy = true; w._photoRaw = null; findMenu(false); closeSheet(); closeOverview();
  const root = w.root, cv = w.renderer.domElement, { w: vw, h: vh } = w.size;
  const btn = $('.wd-photo', root); btn?.setAttribute('aria-busy', 'true'); btn?.classList.add('busy');
  toast('Taking photo…'); haptic(8);
  let snap = null;
  root.classList.add('photo');
  try {
    const cineWas = w.root.classList.contains('cine');
    w.root.classList.add('cine');
    const pr = Math.min(2.8, Math.max(1.2, 1600 / Math.min(vw, vh)));
    w.renderer.setPixelRatio(pr); w.renderer.setSize(vw, vh, false); w.renderer.render(w.scene, w.camera);
    snap = document.createElement('canvas'); snap.width = cv.width; snap.height = cv.height;
    snap.getContext('2d').drawImage(cv, 0, 0);
    if (!cineWas) w.root.classList.remove('cine');
  } catch { snap = null; }
  finally {
    root.classList.remove('photo');
    if (W === w) { w.renderer.setPixelRatio(w.pr); w.renderer.setSize(w.size.w, w.size.h, false); }
  }
  w.photoBusy = false; btn?.removeAttribute('aria-busy'); btn?.classList.remove('busy');
  if (W !== w || !snap || snap.width < 16) { toast('Could not take a photo'); return; }
  w._photoRaw = snap;
  w._photoSize = posterSize() === 'story' || posterSize() === 'post' ? posterSize() : 'view';
  w._photoFrame = posterOn();
  photoPreview();
}
function closePhotoPreview() {
  const r = W?.root, d = r && $('.wd-pv', r); if (d) d.remove();
  if (W?.pvUrl) { try { URL.revokeObjectURL(W.pvUrl); } catch {} W.pvUrl = null; }
  if (W) W._photoBlob = null;
  syncChromeInert(); sitUI();
}
async function renderPhotoSheet() {
  const d = $('.wd-pv', W?.root); if (!d || !W._photoRaw) return null;
  const framed = W._photoFrame !== false, size = W._photoSize || 'view';
  const cv = composePhoto(W._photoRaw, size, framed);
  if (!cv) return null;
  const blob = await canvasBlob(cv);
  if (!blob || blob.size < 2000) return null;
  if (W.pvUrl) { try { URL.revokeObjectURL(W.pvUrl); } catch {} }
  const url = URL.createObjectURL(blob);
  W.pvUrl = url; W._photoBlob = blob;
  const img = d.querySelector('img'); if (img) { img.hidden = false; img.src = url; }
  d.querySelectorAll('[data-pv]').forEach((b) => {
    const k = b.dataset.pv;
    if (k === 'frame') { b.classList.toggle('on', framed); b.setAttribute('aria-pressed', String(framed)); }
    if (k === 'view' || k === 'post' || k === 'story') { b.classList.toggle('on', size === k); b.setAttribute('aria-pressed', String(size === k)); }
  });
  return blob;
}
function photoPreview() {
  const r = W.root; closePhotoPreview();
  const d = document.createElement('div');
  d.className = 'wd-pv'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-label', 'Your photo');
  const t = $('.wd-toast', r); if (t) { t.hidden = true; t.textContent = ''; clearTimeout(W.toastT); }
  d.innerHTML = `<img alt="Pocket World photo" src="" hidden>
    <div class="wd-pv-tools">
      <div class="wd-qrow" role="group" aria-label="Photo frame and size">
        <button type="button" class="wd-q" data-pv="frame" aria-pressed="false">Frame</button>
        <button type="button" class="wd-q" data-pv="view">This view</button>
        <button type="button" class="wd-q" data-pv="post">Post</button>
        <button type="button" class="wd-q" data-pv="story">Story</button>
      </div>
      <div class="wd-row">
        <button type="button" class="wd-btn" data-pv="share">Share</button>
        <button type="button" class="wd-btn" data-pv="save">Save</button>
        <button type="button" class="wd-btn alt" data-pv="done">Done</button>
      </div>
      <p class="wd-pv-hint">On iPhone, press and hold the photo to save it to Photos.</p>
    </div>`;
  d.addEventListener('pointerdown', (e) => e.stopPropagation());
  d.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-pv]');
    if (!b) { if (e.target === d) closePhotoPreview(); return; }
    const act = b.dataset.pv;
    if (act === 'done') closePhotoPreview();
    else if (act === 'frame') { W._photoFrame = !W._photoFrame; setPosterOn(W._photoFrame); await renderPhotoSheet(); }
    else if (act === 'view' || act === 'post' || act === 'story') { W._photoSize = act; setPosterSize(act === 'view' ? 'view' : act); await renderPhotoSheet(); }
    else if (act === 'share' || act === 'save') {
      const blob = W._photoBlob || await renderPhotoSheet();
      if (!blob) { toast('Could not export this photo'); return; }
      const name = `pocket-world${W.pid ? '-' + W.pid : ''}.png`;
      let file = null; try { file = new File([blob], name, { type: 'image/png' }); } catch {}
      if (act === 'share' && file && navigator.canShare?.({ files: [file] })) {
        try { await navigator.share({ files: [file], title: 'Pocket World' }); toast('Photo ready'); return; }
        catch (err) { if (err?.name === 'AbortError') return; }
      }
      const url = W.pvUrl || URL.createObjectURL(blob);
      const a = document.createElement('a'); a.href = url; a.download = name; a.rel = 'noopener';
      r.appendChild(a); a.click(); a.remove();
      toast('Photo saved');
    }
  });
  r.appendChild(d);
  syncChromeInert(); sitUI();
  renderPhotoSheet().then(() => { d.querySelector('[data-pv="done"]')?.focus({ preventScroll: true }); });
}
function thirstyList() {
  const now = Date.now(), by = W.app.byId(), out = [];
  if (!W?.L) return out;
  for (const p of by.values()) {
    const st = stateOf(p, now);
    if (st.k !== 'wilting' && st.k !== 'withered' && st.k !== 'fading') continue;
    const q = W.L.pos.get(p.i); if (!q) continue;
    const left = st.left == null ? 1e15 : st.left;
    const urgency = st.k === 'withered' ? 0 : st.k === 'wilting' ? 1e12 + left : 2e12 + left;
    out.push({ id: p.i, k: st.k, left, urgency, d: Math.hypot(q.x - (W.pos?.x || 0), q.z - (W.pos?.y || 0)) });
  }
  out.sort((a, b) => a.urgency - b.urgency || a.d - b.d);
  return out;
}
function jumpThirsty() {
  if (W.mode === 'form') { toast('Pick a Pocket first'); return; }
  const list = thirstyList();
  if (!list.length) { toast('No thirsty plants in the garden right now'); return; }
  const cur = list.findIndex((x) => x.id === W.thirstId);
  const next = list[(cur + 1) % list.length];
  W.thirstId = next.id; teleport(next.id);
}
function jumpKind(kind) {
  if (W.mode === 'form') { toast('Pick a Pocket first'); return; }
  const names = W.app.traitNames(), by = W.app.byId(), ids = [];
  for (const p of by.values()) {
    if (!W.L.pos.get(p.i)) continue;
    if (kind === 'seed' && p.seg === 'seed') ids.push(p.i);
    else if (kind === 'spirit' && p.seg === 'reveal') ids.push(p.i);
    else if (kind === 'rare') {
      const t = attrOf(p, names, 'Plant rarity') || attrOf(p, names, 'Tier') || p.s?.tier;
      if (t === 'Rare' || t === 'Epic' || t === 'Legendary' || t === 'One of One') ids.push(p.i);
    }
  }
  if (!ids.length) { toast('None of those are in the garden right now'); return; }
  let id = ids[Math.floor(Math.random() * ids.length)], guard = 0;
  while (id === W.pid && ids.length > 1 && guard++ < 8) id = ids[Math.floor(Math.random() * ids.length)];
  teleport(id);
}
function snapLive() {
  const now = Date.now(), map = new Map();
  if (!W?.app) return map;
  for (const p of W.app.byId().values()) {
    const st = stateOf(p, now);
    map.set(p.i, { k: st.k, seg: p.seg, o: (p.o || '').toLowerCase() });
  }
  return map;
}
function noteLiveChanges(prev, next) {
  if (!prev || !next) return;
  const ev = [];
  for (const [id, a] of next) {
    const b = prev.get(id); if (!b) continue;
    if (b.seg !== a.seg) {
      if (a.seg === 'plant' && b.seg === 'seed') ev.push({ id, text: `Pocket #${id} sprouted` });
      else if (a.seg === 'reveal') ev.push({ id, text: `Pocket #${id} was revealed` });
      else ev.push({ id, text: `Pocket #${id} changed stage` });
    } else if (b.o && a.o && b.o !== a.o) ev.push({ id, text: `Pocket #${id} has a new gardener` });
  }
  if (!ev.length) return;
  ev.slice(0, 3).forEach((e, i) => {
    const t = setTimeout(() => { if (W) pushActivity(e.text, e.id); }, i * 700);
    (W.liveT || (W.liveT = [])).push(t);
  });
  ev.slice(3).forEach((e) => pushActivity(e.text, e.id, { silent: true }));
}
function pushActivity(text, id, opts) {
  if (!W) return;
  if (id && W.L?.pos.has(id)) {
    const q = W.L.pos.get(id);
    W.pulses = (W.pulses || []).concat({ id, t: W.t, x: q.x, z: q.z }).slice(-6);
  }
  if (!opts?.silent) toast(text, 3200);
}
function updateThirstGlow() {
  const mesh = W.thirstMesh; if (!mesh || !W.L) return;
  const list = thirstyList();
  const n = Math.min(list.length, mesh.instanceMatrix.count);
  const dummy = W._thirstDummy || (W._thirstDummy = new THREE.Object3D());
  const pulse = 1 + Math.sin((W.t || 0) * 2.4) * 0.14;
  for (let i = 0; i < n; i++) {
    const q = W.L.pos.get(list[i].id);
    if (!q) { dummy.scale.set(0, 1, 0); }
    else {
      dummy.position.set(q.x, 0.04, q.z);
      const s = (list[i].k === 'withered' ? 1.2 : list[i].k === 'wilting' ? 1 : 0.82) * pulse;
      dummy.scale.set(s, 1, s);
    }
    dummy.updateMatrix();
    mesh.setMatrixAt(i, dummy.matrix);
  }
  mesh.count = n;
  mesh.instanceMatrix.needsUpdate = true;
  mesh.visible = n > 0 && !W.lowFx;
}
function tickPulses() {
  const meshes = W.pulseMesh; if (!meshes) return;
  const live = [];
  for (const p of W.pulses || []) { if ((W.t - p.t) < 2.8 && p.x != null) live.push(p); }
  W.pulses = live;
  for (let i = 0; i < meshes.length; i++) {
    const m = meshes[i], p = live[i];
    if (!p) { m.visible = false; continue; }
    const u = (W.t - p.t) / 2.8;
    m.visible = true;
    m.position.set(p.x, 0.08, p.z);
    const s = 0.7 + u * 3.8;
    m.scale.set(s, 1, s);
    m.material.opacity = (1 - u) * 0.7;
  }
}
function closePops() {
  closeThirst(); closeOverview(); closeMemorialCard();
}
function closeThirst() {
  const el = thirstPop(); if (el) el.hidden = true;
  syncChromeInert(); sitUI();
}
function showThirstList() {
  if (W.mode === 'form') { toast('Pick a Pocket first'); return; }
  if (W.intro) finishIntro(true); setCine(false); findMenu(false); closeSheet(); closeOverview();
  const el = thirstPop(), list = el && $('.wd-pop-list', el); if (!el || !list) return;
  const rows = thirstyList();
  el.hidden = false; sitUI();
  if (!rows.length) { list.innerHTML = '<p class="wd-pop-sub">No plants need water right now.</p>'; return; }
  list.innerHTML = rows.slice(0, 16).map((r) => {
    const label = r.k === 'withered' ? 'needs water now' : r.k === 'wilting' ? (timeLeft(r.left) || 'wilting') : (timeLeft(r.left) || 'fading soon');
    return `<button type="button" class="wd-pop-item k-${r.k}" data-jump="${r.id}" role="listitem"><b>#${r.id}</b><span>${esc(label)}</span></button>`;
  }).join('');
  syncChromeInert();
  $('.wd-pop-item', list)?.focus({ preventScroll: true });
}
async function shareView() {
  const q = viewQuery(), id = W.pid;
  const url = id ? `${location.origin}/w/world/${id}${q || '?at=' + W.pos.x.toFixed(1) + ',' + W.pos.y.toFixed(1)}` : `${location.origin}/#/world${q}`;
  if (await copyText(url)) toast('View link copied'); else toast(url, 8000);
}
const OVER_FILTERS = [
  ['all', 'All'], ['seed', 'Seeds'], ['plant', 'Plants'], ['spirit', 'Spirits'],
  ['Common', 'Common'], ['Uncommon', 'Uncommon'], ['Rare', 'Rare'], ['Epic', 'Epic'], ['Legendary', 'Legendary'], ['ooo', 'One of One'], ['mine', 'Your wallet'],
];
function overFilter() { return W.overFilter || 'all'; }
function openOverview() {
  if (W.mode === 'form') { toast('Pick a Pocket first'); return; }
  if (W.intro) finishIntro(true); setCine(false); findMenu(false); closeSheet(); closeThirst(); closePhotoPreview();
  W.overOn = true; W.overFilter = W.overFilter || 'all';
  const el = $('.wd-over', W.root); if (!el) return;
  el.hidden = false;
  const bar = $('.wd-over-filters', el);
  bar.innerHTML = OVER_FILTERS.map(([id, label]) => `<button type="button" class="wd-over-f${overFilter() === id ? ' on' : ''}" data-over-f="${id}" aria-pressed="${overFilter() === id}">${label}</button>`).join('');
  drawOverview();
  syncChromeInert();
  $('.wd-over-f.on', el)?.focus({ preventScroll: true });
}
function closeOverview() {
  const el = $('.wd-over', W?.root);
  if (el) el.hidden = true;
  if (W) W.overOn = false;
  syncChromeInert();
}
function setOverFilter(id) {
  W.overFilter = id;
  const bar = $('.wd-over-filters', W.root); if (!bar) return;
  bar.querySelectorAll('.wd-over-f').forEach((b) => { const on = b.dataset.overF === id; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
  bar.querySelector(`.wd-over-f[data-over-f="${id}"]`)?.focus({ preventScroll: true });
  drawOverview();
}
function overMatch(p, filt) {
  if (filt === 'all') return true;
  if (filt === 'seed') return p.seg === 'seed';
  if (filt === 'plant') return p.seg === 'plant';
  if (filt === 'spirit') return p.seg === 'reveal';
  if (filt === 'mine') { const me = W.pid && W.app.byId().get(W.pid); return !!(me?.o && p.o && me.o.toLowerCase() === p.o.toLowerCase()); }
  const rar = rarityOf(p);
  if (filt === 'ooo') return rar === 'One of One';
  return rar === filt;
}
function drawOverview() {
  const cv = $('.wd-over-cv', W?.root); if (!cv || !W.L) return;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const css = Math.min(720, (W.size?.w ? W.size.w - 32 : 720) | 0);
  if (cv.width !== (css * dpr) || cv.height !== (css * dpr)) { cv.width = css * dpr; cv.height = css * dpr; cv.style.width = css + 'px'; cv.style.height = css + 'px'; }
  const g = cv.getContext('2d'), S = cv.width, L = W.L, filt = overFilter(), by = W.app.byId(), now = Date.now();
  const B = L.bounds, span = Math.max(B.maxX - B.minX, B.maxZ - B.minZ);
  const ocx = (B.minX + B.maxX) / 2, ocz = (B.minZ + B.maxZ) / 2, sc = S / span;
  const to = (x, z) => [S / 2 + (x - ocx) * sc, S / 2 + (z - ocz) * sc];
  g.setTransform(1, 0, 0, 1, 0, 0);
  const sea = seasonOf().name;
  const grass = sea === 'winter' ? ['#3d5a48', '#2f4a3c'] : sea === 'autumn' ? ['#4a6a38', '#5a5a28'] : sea === 'spring' ? ['#3f7a3c', '#356e34'] : ['#2f5c28', '#2a5424'];
  const soil = sea === 'winter' ? '#4a3a2e' : sea === 'autumn' ? '#6a4428' : '#5c3d26';
  const grd = g.createRadialGradient(S * 0.5, S * 0.48, S * 0.1, S * 0.5, S * 0.5, S * 0.72);
  grd.addColorStop(0, grass[0]); grd.addColorStop(1, grass[1]);
  g.fillStyle = grd; g.fillRect(0, 0, S, S);
  for (const p of L.plots) {
    const [x, z] = to(p.x - p.w / 2, p.z - p.d / 2), [x2, z2] = to(p.x + p.w / 2, p.z + p.d / 2);
    const bw = Math.max(1, x2 - x), bh = Math.max(1, z2 - z);
    g.fillStyle = soil; g.fillRect(x, z, bw, bh);
  }
  { const [x, z] = to(L.pond.x, L.pond.z), [x2] = to(L.pond.x + POND_R, L.pond.z);
    const pr = Math.max(3, x2 - x);
    g.fillStyle = 'rgba(10, 30, 24, 0.22)'; g.beginPath(); g.arc(x + pr * 0.06, z + pr * 0.08, pr * 1.06, 0, 7); g.fill();
    const pg = g.createRadialGradient(x - pr * 0.25, z - pr * 0.3, pr * 0.1, x, z, pr);
    pg.addColorStop(0, '#c8eef8'); pg.addColorStop(0.35, '#5ec4e6'); pg.addColorStop(1, '#2a7ca8');
    g.fillStyle = pg; g.beginPath(); g.arc(x, z, pr, 0, 7); g.fill();
    g.strokeStyle = 'rgba(226, 210, 164, 0.7)'; g.lineWidth = Math.max(1.5, pr * 0.06); g.stroke();
  }
  const me = W.pid && by.get(W.pid), mine = me?.o && me.o.toLowerCase();
  let hits = 0;
  const dots = [];
  for (const p of by.values()) {
    const q = L.pos.get(p.i); if (!q) continue;
    const on = overMatch(p, filt);
    if (on) hits++;
    const st = stateOf(p, now), rar = rarityOf(p);
    let col = st.k === 'spirit' ? '#f1ecff' : st.k === 'seed' ? '#c9a27a' : st.k === 'wilting' || st.k === 'withered' ? '#ff7a59' : st.k === 'fading' ? '#e6d36a' : '#8fe36b';
    if (filt !== 'all' && filt !== 'seed' && filt !== 'plant' && filt !== 'spirit' && filt !== 'mine' && RARITY_COL[rar]) col = RARITY_COL[rar];
    dots.push({ id: p.i, x: q.x, z: q.z, on, col, mine: !!(mine && p.o && p.o.toLowerCase() === mine), home: p.i === W.pid });
  }
  for (const d of dots) {
    const [x, z] = to(d.x, d.z);
    g.globalAlpha = d.on ? 1 : 0.12;
    g.fillStyle = d.col;
    const r = d.on ? (S > 500 ? 2.2 : 1.6) : (S > 500 ? 1.2 : 1);
    g.beginPath(); g.arc(x, z, r, 0, 7); g.fill();
    if (d.on && d.mine) { g.strokeStyle = '#e8b63a'; g.lineWidth = 1.4; g.stroke(); }
  }
  g.globalAlpha = 1;
  const home = me?.o && L.plots.find((p) => p.owner === me.o.toLowerCase());
  if (home) {
    const [x, z] = to(home.x - home.w / 2, home.z - home.d / 2), [x2, z2] = to(home.x + home.w / 2, home.z + home.d / 2);
    g.strokeStyle = '#e8b63a'; g.lineWidth = Math.max(2, S * 0.004); g.strokeRect(x, z, Math.max(2, x2 - x), Math.max(2, z2 - z));
  }
  if (W.mode !== 'form') {
    const [x, z] = to(W.pos.x, W.pos.y);
    g.fillStyle = '#fff'; g.strokeStyle = '#102008'; g.lineWidth = 2;
    g.beginPath(); g.arc(x, z, Math.max(5, S * 0.01), 0, 7); g.fill(); g.stroke();
  }
  g.fillStyle = 'rgba(16,32,8,.86)'; g.beginPath(); g.moveTo(S * 0.5, S * 0.018); g.lineTo(S * 0.522, S * 0.048); g.lineTo(S * 0.478, S * 0.048); g.closePath(); g.fill();
  g.fillStyle = '#fffce8'; g.font = `700 ${Math.max(10, S * 0.022)}px ui-sans-serif, system-ui, sans-serif`; g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText('N', S * 0.5, S * 0.05);
  const hint = $('.wd-over-hint', W.root);
  if (hint) hint.textContent = `${hits.toLocaleString()} Pocket${hits === 1 ? '' : 's'} · tap to jump there`;
  W._overDots = dots;
}
function pickOverview(ev) {
  const cv = $('.wd-over-cv', W.root); if (!cv) return;
  const r = cv.getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
  const L = W.L, B = L.bounds, span = Math.max(B.maxX - B.minX, B.maxZ - B.minZ);
  const ocx = (B.minX + B.maxX) / 2, ocz = (B.minZ + B.maxZ) / 2;
  const scx = r.width / span, scz = r.height / span;
  const hits = W._overDots || [];
  let best = null, bd = 18;
  for (const d of hits) {
    if (!d.on) continue;
    const px = r.width / 2 + (d.x - ocx) * scx, pz = r.height / 2 + (d.z - ocz) * scz;
    const dd = Math.hypot(px - x, pz - y);
    if (dd < bd) { bd = dd; best = d; }
  }
  if (best) { closeOverview(); teleport(best.id); haptic(10); }
}


function resolveGo(raw) {
  const v = String(raw ?? '').trim().replace(/^#/, '');
  if (/^\d{1,4}$/.test(v)) {
    const n = Number(v);
    if (n < 1 || n > SUPPLY) return { error: 'Type a Pocket number from 1 to 2,500' };
    return { id: n };
  }
  const addr = v.toLowerCase();
  if (/^0x[0-9a-f]{40}$/.test(addr)) {
    const ids = [];
    for (const p of W.app.byId().values()) { if ((p.o || '').toLowerCase() === addr && (!W.L || W.L.pos.get(p.i))) ids.push(p.i); }
    if (!ids.length) return { error: 'No Pockets in the garden for that wallet' };
    return { id: ids.find((i) => i !== W.pid) || ids[0], wallet: true };
  }
  return { error: 'Type a Pocket number, or paste a 0x wallet' };
}
function findMenu(show) {
  const menu = $('.wd-find-menu', W.root), btn = $('.wd-find', W.root);
  if (!menu) return;
  if (show === false || (show == null && !menu.hidden)) { menu.hidden = true; btn?.setAttribute('aria-expanded', 'false'); return; }
  if (W.intro) finishIntro(true);
  menu.innerHTML = '';
  const add = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.setAttribute('role', 'menuitem'); b.textContent = label; b.addEventListener('click', () => { findMenu(false); fn(); }); menu.appendChild(b); };
  add('Thirsty plants', showThirstList);
  add('Garden overview', openOverview);
  add('Tour the garden', startTour);
  if (memorialWanted()) add('Memorial', goMemorial);
  const plot = walletIdsHere();
  if (plot) add(`Other Pockets here (${plot.n})`, showWalletList);
  add(W.cine ? 'Show the controls' : 'Hide the controls', () => setCine(!W.cine, !W.cine));
  menu.hidden = false; btn?.setAttribute('aria-expanded', 'true');
}
function nearBench() {
  if (!W.benches || W.mode === 'form' || burrowing()) return null;
  let best = null, bd = 1.7;
  for (const b of W.benches) { const d = Math.hypot(b.x - W.pos.x, b.z - W.pos.y); if (d < bd) { bd = d; best = b; } }
  return best;
}
function sitUI() {
  const el = $('.wd-sit', W.root); if (!el) return;
  const blocked = W.mode === 'form' || burrowing() || !!$('.wd-pv', W.root) || !!W.overOn || (thirstPop() && !thirstPop().hidden) || sheetIsOpen() || ($('.wd-mem', W.root) && !$('.wd-mem', W.root).hidden) || !!$('.wd-mem-fade.on', W.root);
  if (blocked) { el.hidden = true; return; }
  const b = W.sit || nearBench();
  el.hidden = !b;
  const btn = $('button', el); if (!btn) return;
  btn.textContent = W.sit ? 'Get up' : 'Sit on the bench';
  el.classList.toggle('up', !!W.sit);
  btn.setAttribute('aria-label', btn.textContent);
}
function sitToggle() {
  haptic(10);
  if (W.sit) { W.sit = null; W.idle = 0; sitUI(); refreshYou(); toast('Up you get'); return; }
  const b = nearBench(); if (!b) return;
  if (W.player?.style?.mode === 'float') { W.hover = Math.min(W.hover, 0.9); W.flyBias = 0; }
  W.depth = 0;
  const fx = W.L.pond.x - b.x, fz = W.L.pond.z - b.z, fl = Math.hypot(fx, fz) || 1;
  W.pos.set(b.x + fx / fl * 0.22, b.z + fz / fl * 0.22); W.vel.set(0, 0);
  W.yaw = Math.atan2(W.L.pond.x - b.x, W.L.pond.z - b.z);
  W.pitch = 0.22; W.dist = clampZoom(7.5);
  W.sit = b; snapCam(); sitUI(); refreshYou(); toast('Sitting by the pond');
}
function bindUI(sig) {
  const r = W.root, cv = $('.wd-cv', r);
  const skipFx = (ev) => { if (W.intro || W.tour) { skipCineAll(); ev.preventDefault?.(); ev.stopPropagation?.(); } };
  r.addEventListener('pointerdown', (ev) => { if (W.intro || W.tour) skipFx(ev); }, { ...sig, capture: true });
  $('.wd-back', r).addEventListener('click', () => W.hooks.close(), sig);
  const goIn = $('.wd-go input', r);
  $('.wd-go', r).addEventListener('submit', (e) => { e.preventDefault(); if (pickHighlightedSuggest()) return; const found = resolveGo(goIn.value); if (found.error) { toast(found.error); return; } hideSuggest(); goIn.value = ''; goIn.blur(); if (W.mode === 'form') { location.hash = `#/world/${found.id}`; return; } teleport(found.id); }, sig);
  goIn.addEventListener('input', () => fillSuggest(goIn), sig);
  goIn.addEventListener('focus', () => fillSuggest(goIn), sig);
  goIn.addEventListener('blur', () => setTimeout(hideSuggest, 180), sig);
  $('.wd-snd', r).addEventListener('click', () => { AMB.set(!AMB.on); sndBtn(); }, sig); AMB.on = AMB.want(); sndBtn();
  $('.wd-title', r)?.addEventListener('click', () => { W.skyMode = { auto: 'day', day: 'night', night: 'auto' }[W.skyMode] || 'auto'; try { localStorage.setItem('world:sky', W.skyMode); } catch {} updateSky(); toast(W.skyMode === 'auto' ? autoSkyToast() : W.skyMode === 'day' ? 'Always day' : 'Always night'); }, sig);
  $('.wd-share', r).addEventListener('click', share, sig);
  $('.wd-photo', r)?.addEventListener('click', (e) => { e.preventDefault(); photo(); }, sig);
  $('.wd-find', r)?.addEventListener('click', (e) => { e.stopPropagation(); closeSheet(); findMenu(); }, sig);
  $('.wd-gear', r)?.addEventListener('click', (e) => { e.stopPropagation(); const sh = $('.wd-sheet', r); if (sh && !sh.hidden) closeSheet(); else openSheet(); }, sig);
  $('.wd-sheet', r)?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget || e.target.closest?.('[data-sheet="close"]')) { closeSheet(); return; }
    const q = e.target.closest?.('[data-q]'); if (q) { applyQuality(q.dataset.q, true); return; }
    const act = e.target.closest?.('[data-act]')?.dataset.act;
    if (act === 'tour') { closeSheet(); startTour(); }
    else if (act === 'overview') { closeSheet(); openOverview(); }
    else if (act === 'thirst') { closeSheet(); showThirstList(); }
    else if (act === 'sky-auto' || act === 'sky-day' || act === 'sky-night') { W.skyMode = act.slice(4); try { localStorage.setItem('world:sky', W.skyMode); } catch {} updateSky(true); renderSheet(); }
    else if (act === 'wx-clear' || act === 'wx-rain') { setWeather(act === 'wx-rain' ? 'rain' : 'clear'); renderSheet(); }
    else if (act === 'cine') { closeSheet(); setCine(true, true); toast('Controls hidden — press I or Esc to show them'); }
    else if (act === 'poster') { setPosterOn(!posterOn()); toast(posterOn() ? 'Photos will include a poster frame' : 'Photos will be the garden only'); renderSheet(); }
    else if (act === 'play-single') { setMpPref(false); toast('Single player — just you, on this device'); }
    else if (act === 'play-mp') { setMpPref(true); toast(mpUrl() ? 'Multiplayer on — others appear as roaming as #N (unverified)' : 'Multiplayer is offline right now. The garden still works.'); }
  }, sig);
  $('[data-sit]', r)?.addEventListener('click', (e) => { e.preventDefault(); sitToggle(); }, sig);
  $('[data-mem="open"]', r)?.addEventListener('click', (e) => { e.preventDefault(); openMemorialCard(); }, sig);
  $('[data-mem="close"]', r)?.addEventListener('click', (e) => { e.preventDefault(); closeMemorialCard(); }, sig);
  $('[data-mem="leave"]', r)?.addEventListener('click', (e) => { e.preventDefault(); exitMemorial(); }, sig);
  addEventListener('pointerdown', (e) => { if (!e.target.closest?.('.wd-find-menu, .wd-find')) findMenu(false); }, sig);
  addEventListener('click', (e) => { if (!e.target.closest?.('.wd-find-menu, .wd-find')) findMenu(false); }, sig);

  const fly = $('.wd-fly', r);
  const flyEnd = () => { W.flyHold = 0; };
  fly?.addEventListener('pointerdown', (e) => { const b = e.target.closest('[data-fly]'); if (!b) return; e.preventDefault(); e.stopPropagation(); W.flyHold = Number(b.dataset.fly) || 0; try { b.setPointerCapture(e.pointerId); } catch {} }, sig);
  fly?.addEventListener('pointerup', flyEnd, sig); fly?.addEventListener('pointercancel', flyEnd, sig); fly?.addEventListener('pointerleave', flyEnd, sig);
  (function bindMap() {
    const map = $('.wd-map', r); if (!map) return;
    let drag = null;
    const pt = (e) => { const b = map.getBoundingClientRect(); return [(e.clientX - b.left) / b.width * 160, (e.clientY - b.top) / b.height * 160]; };
    map.addEventListener('wheel', (e) => {
      e.preventDefault(); e.stopPropagation();
      if (W.mode === 'form') return;
      const [mx, my] = pt(e), [wx, wz] = fromMap(mx, my);
      const next = clamp((W.mapZoom || 1) * (e.deltaY > 0 ? 0.82 : 1.22), 1, 5);
      setMapZoom(next, wx, wz);
    }, { ...sig, passive: false });
    map.addEventListener('pointerdown', (e) => {
      if (W.mode === 'form') return;
      map.setPointerCapture?.(e.pointerId);
      const [mx, my] = pt(e);
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, mx, my, panX: W.mapPanX ?? W.pos.x, panZ: W.mapPanZ ?? W.pos.y, moved: 0 };
    }, sig);
    map.addEventListener('pointermove', (e) => {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      drag.moved = Math.hypot(dx, dy);
      if (drag.moved < 6) return;
      if ((W.mapZoom || 1) <= 1.02) setMapZoom(2.2, W.pos.x, W.pos.y);
      const { s } = mapK();
      const b = map.getBoundingClientRect();
      W.mapPanX = drag.panX - (e.clientX - drag.x) / b.width * 160 / s;
      W.mapPanZ = drag.panZ - (e.clientY - drag.y) / b.height * 160 / s;
      drawMapBase(); drawMap();
    }, sig);
    const end = (e) => {
      if (!drag || (e.pointerId != null && e.pointerId !== drag.id)) return;
      const jumped = drag.moved < 8;
      const mx = drag.mx, my = drag.my; drag = null;
      if (!jumped || W.mode === 'form' || W.memInside) return;
      const [x, z] = fromMap(mx, my);
      W.sit = null; W.idle = 0; W.flyIn = 0; W.travel = null; if (W.intro) finishIntro(true); if (W.tour) finishTour(true);
      W.pos.set(x, z); W.vel.set(0, 0); collide(); if (burrowing() && pondDist() < POND_R + 0.8) W.depth = 0; snapCam(); applyUnderLook(); updatePlot(); sitUI(); haptic(10); haptic(10); toast('Jumped there on the map');
    };
    map.addEventListener('pointerup', end, sig);
    map.addEventListener('pointercancel', () => { drag = null; }, sig);
    map.addEventListener('dblclick', (e) => { e.preventDefault(); if ((W.mapZoom || 1) > 1.05) setMapZoom(1); else setMapZoom(2.6, W.pos.x, W.pos.y); }, sig);
  })();
  $('.wd-labels', r).addEventListener('click', (e) => { const b = e.target.closest('[data-id]'); if (!b) return; if (W.memInside) return; openCard(Number(b.dataset.id)); }, sig);
  $('.wd-card', r).addEventListener('click', (e) => { const b = e.target.closest('[data-act]'); if (!b) return; const id = Number(b.dataset.id); if (b.dataset.act === 'close') closeCard(); else if (b.dataset.act === 'drawer') W.hooks.openDrawer?.(id); else if (b.dataset.act === 'go') { closeCard(); teleport(id); } }, sig);
  const typing = (e) => { const t = e.target; return t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable); };
  const blocked = () => W.paused || W.overOn || !!$('.wd-pv', r) || document.body.classList.contains('wr-on') || $('#drawer')?.classList.contains('on') || thirstPop(r)?.hidden === false;
  const MOVE = ['w', 'a', 's', 'd', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright', 'shift', 'q', 'e'];
  addEventListener('keydown', (e) => { if (W?.intro || W?.tour) { if (e.key === 'Escape' || (!typing(e) && e.key !== 'Shift' && e.key !== 'Control' && e.key !== 'Alt' && e.key !== 'Meta' && e.key !== 'Tab')) { skipCineAll(); e.preventDefault(); } return; } if (sheetIsOpen()) { if (e.key === 'Escape') { closeSheet(); e.preventDefault(); } else if (e.key === 'Tab') trapSheetTab(e); return; } const pv = $('.wd-pv', r); if (pv) { if (e.key === 'Escape') { closePhotoPreview(); e.preventDefault(); } else if (e.key === 'Tab') trapTabIn(pv, e); return; } if (W?.overOn) { const ov = $('.wd-over', r); if (e.key === 'Escape' || (!typing(e) && e.key.toLowerCase() === 'o')) { closeOverview(); e.preventDefault(); } else if (e.key === 'Tab') trapTabIn(ov, e); return; } const th = thirstPop(r); if (th && th.hidden === false) { if (e.key === 'Escape') { closeThirst(); e.preventDefault(); } else if (e.key === 'Tab') trapTabIn(th, e); return; } if (e.key === 'Escape' && W?.cine) { setCine(false); e.preventDefault(); return; } if (blocked() || e.metaKey || e.ctrlKey || e.altKey) return; if (typing(e)) { if (e.key === 'Escape' && r.contains(e.target)) { e.target.blur(); e.preventDefault(); } return; } const k = e.key.toLowerCase();
    if (k === 'e' && (W.sit || nearBench())) { sitToggle(); W.keys.delete('e'); e.preventDefault(); return; }
    if (MOVE.includes(k) || k === ' ' || k === 'r' || k === 'c' || k === 'z') { W.keys.add(k); if (k.startsWith('arrow') || k === ' ') e.preventDefault(); }
    if (k === 'escape') { if ($('.wd-pv', r)) { closePhotoPreview(); e.preventDefault(); return; } if ($('.wd-sheet', r) && !$('.wd-sheet', r).hidden) { closeSheet(); e.preventDefault(); return; } if ($('.wd-over', r) && !$('.wd-over', r).hidden) { closeOverview(); e.preventDefault(); return; } if (thirstPop(r) && !thirstPop(r).hidden) { closeThirst(); e.preventDefault(); return; } const m = $('.wd-find-menu', r); if (m && !m.hidden) { findMenu(false); $('.wd-find', r)?.focus(); e.preventDefault(); return; } if ($('.wd-mem', r) && !$('.wd-mem', r).hidden) { closeMemorialCard(); e.preventDefault(); return; } if (!$('.wd-card', r).hidden) { closeCard(); e.preventDefault(); return; } if (W.memInside) { exitMemorial(); e.preventDefault(); return; } if (W.sit) { sitToggle(); e.preventDefault(); } return; }
    if (k === 'f' || k === '/') { const inp = $('.wd-start:not([hidden]) input', r) || $('.wd-go input', r); inp?.focus(); inp?.select(); e.preventDefault(); return; }
    if (k === '?' || k === 'h') { const sh = $('.wd-sheet', r); if (sh && !sh.hidden) closeSheet(); else openSheet(); e.preventDefault(); return; }
    if (k === 'p') { photo(); e.preventDefault(); return; }
    if (k === 'v') { resetCam(); e.preventDefault(); return; }
    if (k === 't') { startTour(); e.preventDefault(); return; }
    if (k === 'i' || k === '\\') { setCine(!W.cine, !W.cine); e.preventDefault(); return; }

    if (k === 'o') { if (W.overOn) closeOverview(); else openOverview(); e.preventDefault(); return; }
    if (k === '+' || k === '=') W.dist = clampZoom(W.dist - 1); if (k === '-') W.dist = clampZoom(W.dist + 1); }, sig);
  addEventListener('keyup', (e) => W.keys.delete(e.key.toLowerCase()), sig);
  addEventListener('blur', () => { W.keys.clear(); W.flyHold = 0; W.joy = null; W.pointers.clear(); W.pinch = 0; joyUI(); }, sig);
  r.addEventListener('click', (e) => {
    const jump = e.target.closest?.('[data-jump]'); if (jump && jump.dataset.jump) { const id = Number(jump.dataset.jump); if (id) { closePops(); teleport(id); } return; }
    if (e.target.closest?.('[data-pop="close"]')) { closePops(); return; }
    if (e.target.closest?.('[data-over="close"]')) { closeOverview(); return; }
    const filt = e.target.closest?.('[data-over-f]'); if (filt) { setOverFilter(filt.dataset.overF); return; }
    /* garden dialogs handled above */
  }, sig);
  $('.wd-over-cv', r)?.addEventListener('click', (e) => pickOverview(e), sig);
  document.addEventListener('visibilitychange', () => { if (document.hidden && W) { W.keys.clear(); W.flyHold = 0; W.joy = null; W.pointers.clear(); W.pinch = 0; joyUI(); saveWalk(); W.sleeping = true; cancelAnimationFrame(W.raf); W.raf = 0; AMB.sleep(); try { W.mp?.setHidden?.(true); } catch {} } else if (W) { W.sleeping = false; W.last = performance.now(); W.vel.set(0, 0); W.slow = 0; W.fast = 0; try { resize(); } catch {} try { updateSky(true); } catch {} if (AMB.on && !W.paused && !W.failed) AMB.wake(); try { W.mp?.setHidden?.(false); } catch {} if (!W.paused && !W.failed && !W.raf) W.raf = requestAnimationFrame(frame); } }, sig);
  cv.addEventListener('contextmenu', (e) => e.preventDefault(), sig);
  cv.addEventListener('wheel', (e) => { e.preventDefault(); W.idle = 0; const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 800 : 1; W.dist = clampZoom(W.dist * (1 + clamp(e.deltaY * unit / 240, -1.6, 1.6) * 0.12)); }, { passive: false, signal: sig.signal });
  cv.addEventListener('pointerdown', (e) => {
    if (W.paused) return; try { cv.setPointerCapture(e.pointerId); } catch {}
    const touch = e.pointerType !== 'mouse';
    const jc = joyCenter(), inJoy = touch && W.mode !== 'form' && !W.joy && jc && Math.hypot(e.clientX - jc.x, e.clientY - jc.y) < 72;
    W.pointers.set(e.pointerId, { type: inJoy ? 'joy' : 'look', x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t0: performance.now(), t: performance.now() });
    if (inJoy) { W.joy = { id: e.pointerId, bx: jc.x, by: jc.y, x: 0, y: 0 }; joyUI(); }
    if (AMB.on) AMB.wake();
  }, sig);
  cv.addEventListener('pointermove', (e) => {
    const pt = W.pointers.get(e.pointerId); if (!pt) return; const dx = e.clientX - pt.x, dy = e.clientY - pt.y; pt.x = e.clientX; pt.y = e.clientY;
    if (pt.type === 'joy' && W.joy) { let jx = e.clientX - W.joy.bx, jy = e.clientY - W.joy.by; const l = Math.hypot(jx, jy), mx = 55; if (l > mx) { jx *= mx / l; jy *= mx / l; } W.joy.x = jx / mx; W.joy.y = jy / mx; joyUI(); return; }
    const looks = [...W.pointers.values()].filter((p) => p.type === 'look');
    if (looks.length >= 2) { const [a, b2] = looks, d = Math.hypot(a.x - b2.x, a.y - b2.y); if (W.pinch) W.dist = clampZoom(W.dist * W.pinch / d); W.pinch = d; return; }
    if (W.mode === 'form') return;
    W.idle = 0; W.flyIn = 0;
    const ys = e.pointerType !== 'mouse' ? 0.0052 : 0.0065, ps = e.pointerType !== 'mouse' ? 0.0036 : 0.0045;
    const now = performance.now(), idt = Math.max(8, now - (pt.t || now));
    pt.t = now;
    W.lookVx = (dx * ys) / (idt / 1000);
    W.lookVy = (dy * ps) / (idt / 1000);
    W.lookTouch = e.pointerType !== 'mouse';
    W.yaw -= dx * ys; W.pitch = clamp(W.pitch + dy * ps, 0.16, 1.25);
  }, sig);
  const up = (e) => {
    const pt = W.pointers.get(e.pointerId); if (!pt) return; W.pointers.delete(e.pointerId); W.pinch = 0;
    if (pt.type === 'joy') {
      if (W.joy) W.joyCoast = { x: W.joy.x, y: W.joy.y };
      W.joy = null; joyUI(); return;
    }
    if (e.type === 'pointerup' && Math.hypot(pt.x - pt.sx, pt.y - pt.sy) < 9 && performance.now() - pt.t0 < 400) {
      const now = performance.now(), last = W.lastTap;
      if (last && now - last.t < 340 && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 36) { W.lastTap = null; resetCam(); return; }
      W.lastTap = { t: now, x: e.clientX, y: e.clientY };
      pick(e.clientX, e.clientY);
    }
  };
  cv.addEventListener('pointerup', up, sig); cv.addEventListener('pointercancel', up, sig);
}
function joyCenter() { const j = $('.wd-joy', W.root); if (!j || j.style.display === 'none' || W.mode === 'form') return null; const r = j.getBoundingClientRect(); if (r.width < 8) return null; return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; }
function joyUI() { const j = $('.wd-joy', W.root); if (!j) return; const on = !!W.joy; j.classList.toggle('on', on); const k = j.firstElementChild; k.style.transform = on ? `translate(${(W.joy.x * 36).toFixed(1)}px,${(W.joy.y * 36).toFixed(1)}px)` : ''; }
function sndBtn() { const b = $('.wd-snd', W.root); b.setAttribute('aria-pressed', String(AMB.on)); b.setAttribute('aria-label', AMB.on ? 'Turn sound off' : 'Turn sound on'); b.classList.toggle('on', AMB.on); }
async function copyText(str) {
  try { await navigator.clipboard.writeText(str); return true; } catch {}
  try { const ta = document.createElement('textarea'); ta.value = str; ta.setAttribute('readonly', ''); ta.style.cssText = 'position:fixed;left:0;top:0;opacity:0'; document.body.appendChild(ta); ta.focus(); ta.select(); ta.setSelectionRange(0, str.length); try { const ok = document.execCommand('copy'); return ok; } finally { ta.remove(); } } catch { return false; }
}
async function share() {
  const id = W.pid, q = viewQuery(), url = id ? `${location.origin}/w/world/${id}${q}` : `${location.origin}/#/world${q}`, p = id && W.app.byId().get(id);
  const text = p ? `Roaming the Pocket garden as Pocket #${id}${p.seg === 'reveal' && p.s?.name ? ` (${p.s.name})` : ''} 🌱` : 'Pocket World: a 3D garden of all 2,500 Pockets 🌱';
  if (navigator.share && (coarse() || !navigator.clipboard)) { try { await navigator.share({ title: 'Pocket World', text, url }); return; } catch (e) { if (e?.name === 'AbortError') return; } }
  if (await copyText(url)) toast(q ? 'Link copied (opens this view)' : 'Link copied'); else toast(url, 8000);
}

// ---------------- cards, labels, picking ----------------
function describe(p) {
  const st = stateOf(p), s = styleFor(p, W.app.traitNames());
  if (p.seg === 'reveal') return { title: p.s?.name || `Spirit #${p.i}`, sub: `Pocket #${p.i} · spirit${p.rk != null ? ` · rank #${p.rk.toLocaleString('en-US')}` : ''}`, extra: p.s?.lore || (p.kind ? `Grew from a ${p.kind}.` : ''), s };
  if (p.seg === 'seed') return { title: `Pocket #${p.i}`, sub: `${p.kind ? p.kind + ' · ' : ''}seed, still in the soil`, extra: 'Water it on Pocket Pad and it sprouts into a plant.', s };
  const word = { healthy: 'healthy', fading: 'getting thirsty', wilting: 'wilting, under 24h left', withered: 'past its clock' }[st.k];
  return { title: `Pocket #${p.i}`, sub: `${p.kind ? p.kind + ' · ' : ''}plant · ${word}`, extra: `${st.left != null ? timeLeft(st.left) + ' on its 72h clock · ' : ''}${p.sk ?? 0}-day streak`, s };
}
function openCard(id) {
  closeMemorialCard();
  const p = W.app.byId().get(id); if (!p) return; const d = describe(p), c = $('.wd-card', W.root), q = W.L.pos.get(id);
  c.innerHTML = `<button class="wd-x" type="button" data-act="close" aria-label="Close">${ICON.close}</button><div class="wd-ch">${thumbHTML(p, 3)}<div><b class="t"></b><small class="s"></small></div></div><p class="e"></p><p class="mv"></p><p class="ow"></p>
    <div class="wd-row"><button class="wd-btn" type="button" data-act="drawer" data-id="${p.i}">Details</button><a class="wd-btn alt" href="#/wrapped/${p.i}">Wrapped</a>${id !== W.pid ? `<a class="wd-btn alt" href="#/world/${p.i}">Roam as #${p.i}</a>` : ''}${W.pk?.get(id) && distTo(id) > 6 ? `<button class="wd-btn alt" type="button" data-act="go" data-id="${p.i}">Go there</button>` : ''}</div>`;
  $('.t', c).textContent = d.title; $('.s', c).textContent = d.sub; $('.e', c).textContent = d.extra;
  $('.mv', c).textContent = `${d.s.mode === 'float' ? 'Floats' : 'Moves'} like: ${d.s.label} (${d.s.by})`;
  $('.ow', c).textContent = p.o ? `Lives in ${short(p.o)}'s plot${q ? ` · ${q.plot.n} Pocket${q.plot.n === 1 ? '' : 's'}` : ''}` : '';
  c.hidden = false; W.card = id; W.hi = id; W.hiUntil = Infinity;
}
function closeCard() { const c = $('.wd-card', W.root); if (c) c.hidden = true; if (W.card != null && W.hiUntil === Infinity) W.hi = -1; W.card = null; }
function distTo(id) { const e = W.pk.get(id); return e ? Math.hypot(e.x - W.pos.x, e.z - W.pos.y) : Infinity; }
function teleport(id, opts) {
  if (id === W.pid) { W.travel = null; spawnAt(id); applyUnderLook(); updatePlot(); toast('Back home'); return; }
  const e = W.pk?.get(id); if (!e) { toast(`Pocket #${id} is not in the garden yet`); return; }
  const pl = W.L.pos.get(id)?.plot; let px = e.x, pz = e.z + CELL / 2, yaw = 0;
  if (pl) { const dl = e.x - (pl.x - pl.w / 2), dr = pl.x + pl.w / 2 - e.x, dtp = e.z - (pl.z - pl.d / 2), db = pl.z + pl.d / 2 - e.z, m = Math.min(dl, dr, dtp, db);
    if (m === db) { pz = pl.z + pl.d / 2 + 1; yaw = 0; } else if (m === dtp) { pz = pl.z - pl.d / 2 - 1; yaw = Math.PI; } else if (m === dr) { px = pl.x + pl.w / 2 + 1; pz = e.z; yaw = Math.PI / 2; } else { px = pl.x - pl.w / 2 - 1; pz = e.z; yaw = -Math.PI / 2; } }
  const span = Math.hypot(px - W.pos.x, pz - W.pos.y);
  const instant = opts?.instant || reduce() || !W.motion || span < 5;
  const finish = () => {
    W.sit = null; W.idle = 0; W.flyIn = 0; W.travel = null;
    W.pos.set(px, pz); W.vel.set(0, 0); W.yaw = yaw; W.pitch = burrowing() ? 0.28 : 0.36; W.dist = clampZoom(W.size.w < W.size.h ? 8.5 : 7);
    collide();
    if (W.player?.style.mode === 'float') { W.depth = 0; W.hover = clearanceAt(W.pos.x, W.pos.y, 0); }
    else if (isSeed()) { W.hover = 0; if ((W.depth || 0) > 0.2 && pondDist() < POND_R + 1.2) W.depth = 0; }
    else { W.depth = 0; W.hover = 0; }
    snapCam(); applyUnderLook(); updatePlot();
    W.hi = id; W.hiUntil = W.t + 8; W.labKey = null; toast(`Teleported to Pocket #${id}`);
  };
  if (instant) { finish(); return; }
  if (W.tour) finishTour(true);
  if (W.intro) finishIntro(true);
  W.sit = null; W.idle = 0; W.flyIn = 0; W.vel.set(0, 0);
  W.hi = id; W.hiUntil = W.t + 10; W.labKey = null;
  W.travel = {
    t: 0, dur: clamp(0.55 + span * 0.01, 0.7, 1.25),
    from: { x: W.pos.x, z: W.pos.y, yaw: W.yaw, pitch: W.pitch, dist: W.distCur ?? W.dist },
    to: { x: px, z: pz, yaw, pitch: burrowing() ? 0.28 : 0.36, dist: W.size.w < W.size.h ? 8.5 : 7, id, finish },
  };
}
function tickTravel(dt) {
  const T = W.travel; if (!T) return false;
  T.t += dt;
  const u = clamp(T.t / T.dur, 0, 1), e = u * u * (3 - 2 * u);
  W.pos.set(lerp(T.from.x, T.to.x, e), lerp(T.from.z, T.to.z, e));
  W.vel.set(0, 0);
  W.yaw = lerpAng(T.from.yaw, T.to.yaw, e);
  W.pitch = lerp(T.from.pitch, T.to.pitch, e);
  W.dist = clampZoom(lerp(T.from.dist, T.to.dist, e));
  W.distCur = W.dist;
  collide();
  const g = heightAt(W.pos.x, W.pos.y);
  const y = W.player?.style?.mode === 'float' ? 1.55 + W.hover * 0.88 : burrowing() ? g - Math.min(Math.max(W.depth * 0.28, 0.35), 0.65) : 1.15 + g;
  W.camT.set(W.pos.x, y, W.pos.y);
  placeCam(1);
  if (u >= 1) { const done = T.to.finish; W.travel = null; done?.(); try { ensurePlayerVisible(true); } catch {} }
  return true;
}
const V = new THREE.Vector3();
function pick(cx, cy) {
  if (!W.pk) return; const b = $('.wd-cv', W.root).getBoundingClientRect(), x = cx - b.left, y = cy - b.top; if (pickMemorial(x, y)) return; let best = null, bd = 44;
  for (const e of W.pk.values()) {
    if (e.id === W.pid) continue; const dc = Math.hypot(e.x - W.camera.position.x, e.z - W.camera.position.z); if (dc > 90) continue;
    V.set(e.x, e.hover + e.h * 0.55, e.z).project(W.camera); if (V.z > 1 || V.z < -1) continue;
    const d = Math.hypot((V.x + 1) / 2 * W.size.w - x, (1 - V.y) / 2 * W.size.h - y) + dc * 0.15; if (d < bd) { bd = d; best = e; }
  }
  if (best) openCard(best.id); else closeCard();
}
function labelText(p) {
  const st = stateOf(p);
  if (p.seg === 'reveal') return `#${p.i} · ${p.s?.name || 'Spirit'}`;
  if (p.seg === 'seed') return `#${p.i} · Seed`;
  if (st.left == null) return `#${p.i} · Plant`;
  if (st.left <= 0) return `#${p.i} · past clock`;
  const t = timeLeft(st.left);
  if (st.k === 'wilting') return `#${p.i} · thirsty, ${t}`;
  if (st.k === 'fading') return `#${p.i} · ${t} · fading`;
  return `#${p.i} · ${t}`;
}
function labelSafe() {
  const w = W.size.w, h = W.size.h, cs = getComputedStyle(W.root), px = (n) => parseFloat(cs.getPropertyValue('--sai-' + n)) || 0;
  const pad = { l: 8 + px('l'), t: 8 + px('t'), r: w - 8 - px('r'), b: h - 8 - px('b') };
  const o = W.root.getBoundingClientRect(), boxes = [];
  for (const e of W.root.querySelectorAll('.wd-top, .wd-you, .wd-plot, .wd-mp, .wd-toast, .wd-help, .wd-map-wrap, .wd-sit, .wd-card, .wd-fly, .wd-joy')) {
    if (e.hidden || e.classList.contains('gone') || !e.offsetWidth) continue;
    const s = getComputedStyle(e); if (s.visibility === 'hidden' || s.display === 'none' || +s.opacity === 0) continue;
    const r = e.getBoundingClientRect();
    boxes.push({ l: r.left - o.left - 6, t: r.top - o.top - 6, r: r.right - o.left + 6, b: r.bottom - o.top + 6 });
  }
  return { pad, boxes, w, h };
}
function boxHit(x, y, w, h, boxes) {
  for (const b of boxes) if (x < b.r && x + w > b.l && y < b.b && y + h > b.t) return b;
  return null;
}
function placeLab(ax, ay, w, h, pad, boxes) {
  const gap = 6, maxX = Math.max(pad.l, pad.r - w), maxY = Math.max(pad.t, pad.b - h);
  const raw = [[ax - w / 2, ay - h - gap], [ax - w / 2, ay + gap], [ax + gap, ay - h / 2], [ax - w - gap, ay - h / 2]];
  for (const b of boxes) raw.push([b.r + gap, ay - h - gap], [b.l - w - gap, ay - h - gap], [ax - w / 2, b.b + gap], [ax - w / 2, b.t - h - gap], [b.r + gap, ay + gap], [b.l - w - gap, ay + gap]);
  let best = null, bestD = 1e9;
  for (const [tx, ty] of raw) {
    const x = clamp(tx, pad.l, maxX), y = clamp(ty, pad.t, maxY);
    if (boxHit(x, y, w, h, boxes)) continue;
    const d = (x + w / 2 - ax) ** 2 + (y + h / 2 - ay) ** 2;
    if (d < bestD) { bestD = d; best = { x, y, d: Math.sqrt(d) }; }
  }
  if (best) return best;
  // slide out of any remaining overlap; hide rather than cover the top cards
  let x = clamp(ax - w / 2, pad.l, maxX), y = clamp(ay - h - gap, pad.t, maxY);
  for (let i = 0; i < 8; i++) {
    const b = boxHit(x, y, w, h, boxes); if (!b) return { x, y, d: Math.hypot(x + w / 2 - ax, y + h / 2 - ay) };
    const opts = [[x, b.b + gap], [x, b.t - h - gap], [b.r + gap, y], [b.l - w - gap, y]];
    let next = null, nd = 1e9;
    for (const [ox, oy] of opts) {
      const nx = clamp(ox, pad.l, maxX), ny = clamp(oy, pad.t, maxY);
      if (nx === x && ny === y) continue;
      const d = (nx - ax) ** 2 + (ny - ay) ** 2;
      if (d < nd) { nd = d; next = [nx, ny]; }
    }
    if (!next) break; x = next[0]; y = next[1];
  }
  return boxHit(x, y, w, h, boxes) ? null : { x, y, d: Math.hypot(x + w / 2 - ax, y + h / 2 - ay) };
}
function updateLabels() {
  if (W.memInside) { updateMemLabels(); return; }
  const box = $('.wd-labels', W.root); if (!W.pk || W.mode === 'form' || burrowing()) { if (box) box.innerHTML = ''; W.lab = []; W.labKey = burrowing() ? 'under' : ''; return; }
  const cand = []; near(W.pos.x, W.pos.y, (c) => { if (!c.pocket || c.id === W.pid) return; const d = Math.hypot(c.x - W.pos.x, c.z - W.pos.y); if (d < 4.2) cand.push([d, c]); });
  cand.sort((a, b) => a[0] - b[0]); const show = cand.slice(0, 3).map(([, c]) => c); const he = W.hi > 0 && W.pk.get(W.hi); if (he && !show.includes(he)) show.push(he);
  if (W.pid && W.player?.p) {
    const ph = W.player.h || 1, py = (W.player.body?.position.y || 0) - (W.player.pivotC ? ph / 2 : 0);
    show.unshift({ id: W.pid, x: W.pos.x, z: W.pos.y, hover: py, h: ph, bob: 0, ph: 0, seg: W.player.p.seg, you: true });
  }
  const key = show.map((c) => c.id + (c.you ? 'Y' : '')).join(',') + (W.rarity ? 'R' : '');
  if (key !== W.labKey) { W.labKey = key; box.innerHTML = ''; W.lab = show.map((c) => { const p = W.app.byId().get(c.id), st = stateOf(p), rar = rarityOf(p), b = document.createElement('button'); b.className = 'wd-lab s-' + c.seg + (c.you ? ' you' : '') + (st.k === 'wilting' || st.k === 'withered' ? ' wilt' : st.k === 'fading' ? ' fade' : '') + (W.rarity && rar ? ' ' + rarityClass(rar) : ''); b.dataset.id = c.id; b.type = 'button'; b.textContent = c.you ? ('You · ' + labelText(p)) : (W.rarity && rar ? labelText(p) + ' · ' + rar : labelText(p)); box.appendChild(b); return { el: b, c }; }); }
  const { pad, boxes, w: sw, h: sh } = labelSafe();
  for (const item of W.lab || []) {
    const { el, c } = item;
    if (c.you && W.player) {
      c.x = W.pos.x; c.z = W.pos.y; c.h = (W.player.h || 1);
      c.hover = (W.player.body?.position.y || 0) - (W.player.pivotC ? c.h / 2 : 0);
    }
    const wy = c.hover + c.h + 0.35 + (c.bob ? Math.sin(W.t * 1.2 + c.ph) * c.bob * W.motion : 0);
    V.set(c.x, wy, c.z); V.applyMatrix4(W.camera.matrixWorldInverse);
    if (V.z > -0.2) { el.style.display = 'none'; continue; }
    V.set(c.x, wy, c.z).project(W.camera);
    if (V.z < -1 || V.z > 1) { el.style.display = 'none'; continue; }
    const ax = (V.x + 1) / 2 * sw, ay = (1 - V.y) / 2 * sh;
    if (ax < -36 || ax > sw + 36 || ay < -36 || ay > sh + 36) { el.style.display = 'none'; continue; }
    el.style.display = ''; el.style.maxWidth = Math.max(48, pad.r - pad.l) + 'px';
    const lw = Math.min(el.offsetWidth || 80, Math.max(48, pad.r - pad.l)), lh = el.offsetHeight || 24;
    const p = placeLab(ax, ay, lw, lh, pad, boxes);
    if (!p) { el.style.display = 'none'; continue; }
    el.style.transform = 'translate(' + p.x.toFixed(1) + 'px,' + p.y.toFixed(1) + 'px)';
    const edge = ax < 0 || ax > sw || ay < 0 || ay > sh, fade = p.tight || p.d > 100 || edge;
    el.style.opacity = fade ? '0.62' : '1';
    el.style.pointerEvents = fade && (p.d > 130 || edge) ? 'none' : '';
    boxes.push({ l: p.x - 4, t: p.y - 4, r: p.x + lw + 4, b: p.y + lh + 4 });
  }
}
function updatePlot() {
  const el = $('.wd-plot', W.root); if (W.mode === 'form' || W.memInside) { el.hidden = true; if (W.plotGlow) { W.plotGlow.visible = false; W.plotGlow._want = false; } if (W.plotWash) { W.plotWash.visible = false; W.plotWash._want = false; } if (W.memInside) { el.innerHTML = '<span>Memorial</span>'; el.hidden = false; } return; }
  const inPond = Math.hypot(W.pos.x - W.L.pond.x, W.pos.y - W.L.pond.z) < POND_R;
  const G = W.grid, gx = Math.round(W.pos.x) - G.x0, gz = Math.round(W.pos.y) - G.z0, v = gx >= 0 && gz >= 0 && gx < G.w && gz < G.h ? G.a[gz * G.w + gx] : 0;
  const plot = !inPond && v > 0 ? W.L.plots[v - 1] : null, key = inPond ? 'pond' : plot ? plot.owner : '';
  const showWash = !!(plot && !burrowing());
  if (W.plotGlow) {
    W.plotGlow._want = showWash;
    W.plotGlow.visible = showWash;
    if (showWash) { W.plotGlow.position.set(plot.x, 0.12, plot.z); W.plotGlow.scale.set(plot.w + 1.15, 1, plot.d + 1.15); }
  }
  if (W.plotWash) {
    W.plotWash._want = showWash;
    W.plotWash.visible = showWash;
    if (showWash) { W.plotWash.position.set(plot.x, 0.07, plot.z); W.plotWash.scale.set(plot.w + 3.4, 1, plot.d + 3.4); }
  }
  const now = Date.now(), thirst = plot ? plot.ids.reduce((n, id) => { const p = W.app.byId().get(id), st = p && stateOf(p, now); return n + (st && (st.k === 'wilting' || st.k === 'withered') ? 1 : 0); }, 0) : 0;
  if (plot && key) { W.visited?.add(plot.owner); }
  if (key === W.plotKey && el.dataset.thirst === String(thirst)) return; W.plotKey = key; el.dataset.thirst = String(thirst);
  if (!key) { el.hidden = true; el.innerHTML = ''; return; }
  if (key === 'pond') { el.innerHTML = '<span>💧 The pond</span>'; el.hidden = false; return; }
  const me = W.pid && W.app.byId().get(W.pid), mine = !!(me && me.o && plot.owner === me.o.toLowerCase()), okAddr = /^0x[0-9a-f]{40}$/.test(plot.owner);
  el.innerHTML = `<span></span>${thirst ? `<small class="wd-plot-thirst"></small>` : ''}${plot.n > 1 ? '<button type="button" class="wd-mini" data-wallet>Also here</button>' : ''}`;
  $('span', el).textContent = `${mine ? 'Your plot' : short(plot.owner) + "’s plot"} · ${plot.n} Pocket${plot.n === 1 ? '' : 's'}`;
  const th = $('.wd-plot-thirst', el); if (th) th.textContent = thirst === 1 ? '1 thirsty' : `${thirst} thirsty`;
  $('[data-wallet]', el)?.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); showWalletList(); });
  el.hidden = false;
}

// ---------------- mini-map ----------------
function mapK() {
  if (W.memInside && W.memorial?.roomPos) {
    const c = W.memorial.roomPos, span = MEM_ROOM_R * 2.7;
    return { B: { minX: c.x - span / 2, maxX: c.x + span / 2, minZ: c.z - span / 2, maxZ: c.z + span / 2 }, s: 160 / span, cx: c.x, cz: c.z, zoom: 1, span };
  }
  const B = W.L.bounds, full = Math.max(B.maxX - B.minX, B.maxZ - B.minZ);
  const zoom = clamp(W.mapZoom || 1, 1, 5);
  const span = full / zoom;
  const cx = zoom > 1.02 ? (W.mapPanX ?? W.pos.x) : (B.minX + B.maxX) / 2;
  const cz = zoom > 1.02 ? (W.mapPanZ ?? W.pos.y) : (B.minZ + B.maxZ) / 2;
  return { B, s: 160 / span, cx, cz, zoom, span };
}
function toMap(x, z) { const { s, cx, cz } = mapK(); return [80 + (x - cx) * s, 80 + (z - cz) * s]; }
function fromMap(mx, my) {
  const { B, s, cx, cz } = mapK();
  return [clamp(cx + (mx - 80) / s, B.minX + 1, B.maxX - 1), clamp(cz + (my - 80) / s, B.minZ + 1, B.maxZ - 1)];
}
function paintMapBase(g) {
  if (!g || !W?.L) return;
  const L = W.L, now = Date.now();
  g.fillStyle = '#3f7a33'; g.fillRect(0, 0, 160, 160);
  for (const p of L.plots) { const [x, z] = toMap(p.x - p.w / 2, p.z - p.d / 2), [x2, z2] = toMap(p.x + p.w / 2, p.z + p.d / 2); g.fillStyle = '#6e4a2e'; g.fillRect(x, z, Math.max(1, x2 - x), Math.max(1, z2 - z)); }
  { const [x, z] = toMap(L.pond.x, L.pond.z), [x2] = toMap(L.pond.x + POND_R, L.pond.z); g.fillStyle = '#58b4e8'; g.beginPath(); g.arc(x, z, x2 - x, 0, 7); g.fill(); }
  for (const p of W.app.byId().values()) { const q = L.pos.get(p.i); if (!q) continue; const k = stateOf(p, now).k, [x, z] = toMap(q.x, q.z); const thirsty = k === 'wilting' || k === 'withered' || k === 'fading';
    g.fillStyle = k === 'spirit' ? '#f1ecff' : k === 'seed' ? '#c9a27a' : k === 'wilting' || k === 'withered' ? '#ff7a59' : k === 'fading' ? '#e6d36a' : '#8fe36b';
    const rad = thirsty ? 1.7 : 0.7; g.beginPath(); g.arc(x, z, rad, 0, 7); g.fill();
    if (k === 'withered') { g.strokeStyle = '#fff4'; g.lineWidth = 0.8; g.stroke(); } }
}
function drawMapBase() {
  const c = W.mapBase || (W.mapBase = document.createElement('canvas'));
  c.width = c.height = 160;
  const g = c.getContext('2d'); if (!g) return;
  paintMapBase(g);
}
function drawMap() {
  const cv = $('.wd-map', W.root); if (!cv) return;
  if (cv.width !== 160 || cv.height !== 160) { cv.width = 160; cv.height = 160; }
  const g = cv.getContext('2d'); if (!g) return;
  if (W.memInside) {
    paintMemMap(g);
    const [x, z] = toMap(W.pos.x, W.pos.y), a = -W.yaw - Math.PI / 2;
    g.fillStyle = 'rgba(255,255,255,.28)'; g.beginPath(); g.moveTo(x, z); g.arc(x, z, 20, a - 0.55, a + 0.55); g.closePath(); g.fill();
    g.fillStyle = W.player?.style?.mode === 'float' ? '#e6e2ff' : '#fff'; g.strokeStyle = '#102008'; g.lineWidth = 2;
    g.beginPath(); g.arc(x, z, 5, 0, 7); g.fill(); g.stroke();
    g.fillStyle = '#102008'; g.beginPath(); g.moveTo(x + Math.cos(a) * 8, z + Math.sin(a) * 8); g.lineTo(x + Math.cos(a + 2.4) * 4, z + Math.sin(a + 2.4) * 4); g.lineTo(x + Math.cos(a - 2.4) * 4, z + Math.sin(a - 2.4) * 4); g.closePath(); g.fill();
    return;
  }
  // Draw the garden straight onto the visible canvas. A detached cache canvas can come out blank in WebKit.
  paintMapBase(g);
  const he = W.hi > 0 && W.t < (W.hiUntil || 0) && W.pk?.get(W.hi);
  if (he) { const [hx, hz] = toMap(he.x, he.z), pr = 5 + (W.t % 0.9) * 10; g.strokeStyle = `rgba(255,215,106,${Math.max(0, 1 - (W.t % 0.9))})`; g.lineWidth = 2.5; g.beginPath(); g.arc(hx, hz, pr, 0, 7); g.stroke(); g.fillStyle = '#ffd76a'; g.beginPath(); g.arc(hx, hz, 3, 0, 7); g.fill(); }
  for (const p of W.pulses || []) {
    if (p.x == null) continue;
    const [px, pz] = toMap(p.x, p.z), u = Math.min(1, (W.t - p.t) / 2.8);
    g.strokeStyle = `rgba(255, 224, 138, ${1 - u})`; g.lineWidth = 2; g.beginPath(); g.arc(px, pz, 4 + u * 10, 0, 7); g.stroke();
  }
  const me = W.pid && W.app.byId().get(W.pid), home = me?.o && W.L.plots.find((p) => p.owner === me.o.toLowerCase());
  if (home) { const [x, z] = toMap(home.x - home.w / 2, home.z - home.d / 2), [x2, z2] = toMap(home.x + home.w / 2, home.z + home.d / 2); g.strokeStyle = '#e8b63a'; g.lineWidth = 2; g.strokeRect(x, z, Math.max(2, x2 - x), Math.max(2, z2 - z)); }
  try { W.mpMod?.drawMap?.(g, toMap); } catch {}
  if (W.memorial?.door) {
    const [mx, mz] = toMap(W.memorial.door.x, W.memorial.door.z);
    g.strokeStyle = '#c4a46a'; g.lineWidth = 1.6;
    g.beginPath(); g.arc(mx, mz, 5.2, 0, 7); g.stroke();
    g.fillStyle = '#c4a46a'; g.beginPath(); g.arc(mx, mz, 2.1, 0, 7); g.fill();
  }
  if (W.mode === 'form') return;
  const [x, z] = toMap(W.pos.x, W.pos.y), a = -W.yaw - Math.PI / 2;
  g.fillStyle = 'rgba(255,255,255,.28)'; g.beginPath(); g.moveTo(x, z); g.arc(x, z, 20, a - 0.55, a + 0.55); g.closePath(); g.fill();
  const dug = burrowing();
  g.fillStyle = dug ? '#c9a27a' : W.player?.style?.mode === 'float' ? '#e6e2ff' : '#fff'; g.strokeStyle = dug ? '#5a3a22' : '#102008'; g.lineWidth = 2;
  g.beginPath(); g.arc(x, z, dug ? 6 : 5, 0, 7); g.fill(); g.stroke();
  if (dug) { g.strokeStyle = 'rgba(201,162,122,.8)'; g.lineWidth = 1.5; g.beginPath(); g.arc(x, z, 9 + Math.sin(W.t * 4) * 1.2, 0, 7); g.stroke(); }
  g.fillStyle = '#102008'; g.beginPath(); g.moveTo(x + Math.cos(a) * 8, z + Math.sin(a) * 8); g.lineTo(x + Math.cos(a + 2.4) * 4, z + Math.sin(a + 2.4) * 4); g.lineTo(x + Math.cos(a - 2.4) * 4, z + Math.sin(a - 2.4) * 4); g.closePath(); g.fill();
  // North is up on this map (smaller world-Z is the top of the canvas)
  g.fillStyle = 'rgba(16,32,8,.86)'; g.beginPath(); g.moveTo(80, 4); g.lineTo(85.5, 13); g.lineTo(74.5, 13); g.closePath(); g.fill();
  g.fillStyle = '#fffce8'; g.font = '700 9px ui-sans-serif, system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'top'; g.fillText('N', 80, 13);
}

// ---------------- sky (follows the visitor's local time of day) ----------------
function localHour(ms = Date.now()) { const d = new Date(ms); return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600 + d.getMilliseconds() / 3.6e6; }
function clockHour(ms = Date.now()) { return localHour(ms); }
function autoSkyToast() { return 'Sky follows the time of day where you are'; }
try { localStorage.removeItem('world:skyZone'); } catch {}

function sunPose(h, day) {
  const t = clamp((h - 5.0) / 14.6, 0, 1);
  const elev = Math.sin(t * Math.PI);
  const az = -1.05 + t * 2.3;
  const dist = 140;
  const y = lerp(6, 92, Math.max(elev, 0));
  const x = Math.cos(az) * dist, z = Math.sin(az) * dist * 0.85;
  return { x, y: day > 0.02 ? y : -40, z, elev };
}
function updateSky(force) {
  if (!W?.sky) return;
  const h = skyHour();
  let day = smooth(5.2, 7, h) * (1 - smooth(17.6, 19.4, h)); if (W.skyMode === 'day') day = 1; if (W.skyMode === 'night') day = 0;
  const dusk = (W.skyMode === 'auto' && !Number.isFinite(W.hourOverride) ? Math.max(0, 1 - Math.abs(h - 6.3) / 1.15, 1 - Math.abs(h - 18.45) / 1.2)
    : (W.skyMode === 'auto' ? Math.max(0, 1 - Math.abs(h - 6.3) / 1.15, 1 - Math.abs(h - 18.45) / 1.2) : (day > 0.08 && day < 0.85 ? Math.max(0, 0.55 - Math.abs(day - 0.45)) : 0)));
  // when hour is overridden, still compute dusk from that hour
  const duskH = Math.max(0, 1 - Math.abs(h - 6.3) / 1.15, 1 - Math.abs(h - 18.45) / 1.2);
  const duskUse = W.skyMode === 'day' || W.skyMode === 'night' ? 0 : duskH;
  const rain = W.wx === 'rain' ? 1 : 0;
  W.skyAim = { day, dusk: duskUse, rain, h };
  if (force || W.skyDay == null) { W.skyDay = day; W.skyDusk = duskUse; W.skyWet = rain; }
  applySkyLook(force);
  const night = (W.skyDay ?? day) < 0.4, changed = night !== W.night; W.night = night; W.common.uNight.value = night ? 1 : 0;
  const title = $('.wd-title', W.root);
  if (title) {
    title.setAttribute('aria-label', W.skyMode === 'auto' ? `${autoSkyToast()}. Tap for always day` : W.skyMode === 'day' ? 'Always day. Tap for always night' : 'Always night. Tap to follow the time of day where you are');
  }
  let totalM = Math.round(h * 60);
  if (totalM >= 24 * 60) totalM -= 24 * 60;
  if (totalM < 0) totalM += 24 * 60;
  const hh = Math.floor(totalM / 60), mm = totalM % 60;
  const phase = night ? 'night' : duskUse > 0.3 ? (h < 12 ? 'dawn' : 'golden hour') : 'day';
  const long = W.skyMode === 'auto' ? `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')} · ${phase}` : W.skyMode === 'day' ? 'Always day' : 'Always night';
  const ck = $('.wd-clock', W.root); if (ck && ck.textContent !== long) ck.textContent = long;
  if (changed && !force) { if (W.player && W.pid) makePlayer(W.app.byId().get(W.pid)); if (W.mode !== 'form') refreshYou(); }
}
function tickSky(dt) {
  if (!W?.skyAim) return;
  try { ensureNightAtlases(); } catch {}
  const k = 1 - Math.exp(-0.72 * dt);
  W.skyDay += (W.skyAim.day - W.skyDay) * k;
  W.skyDusk += (W.skyAim.dusk - W.skyDusk) * k;
  W.skyWet += (W.skyAim.rain - (W.skyWet || 0)) * k;
  applySkyLook(false);
}
function applySkyLook(force) {
  if (!W?.sky) return;
  const day = W.skyDay == null ? 1 : W.skyDay, dusk = W.skyDusk || 0, rain = W.skyWet || (W.wx === 'rain' ? 1 : 0);
  const h = W.skyAim?.h ?? skyHour();
  let top = mix3(mix3(raw(0x090e28), raw(0x4aa3ff), day), raw(0x9a6ad8), dusk * 0.7), bot = mix3(mix3(raw(0x1a2458), raw(0xdceeff), day), raw(0xffb38a), dusk * 0.82);
  if (rain) { top = mix3(top, [0.32, 0.38, 0.46], 0.62); bot = mix3(bot, [0.5, 0.56, 0.62], 0.55); }
  const sea = seasonOf();
  let seasonCol = [0.85, 0.88, 0.9];
  if (sea.name === 'winter') {
    top = mix3(top, [0.52, 0.64, 0.82], 0.22 * day);
    bot = mix3(bot, [0.78, 0.86, 0.94], 0.2 * day);
    seasonCol = mix3([0.62, 0.74, 0.88], [0.9, 0.93, 0.97], day);
  } else if (sea.name === 'autumn') {
    top = mix3(top, [0.9, 0.62, 0.38], 0.12 * day);
    bot = mix3(bot, [1, 0.78, 0.52], 0.18 * (day * 0.7 + dusk));
    seasonCol = mix3([0.82, 0.52, 0.28], [1, 0.8, 0.52], day);
  } else if (sea.name === 'spring') {
    top = mix3(top, [0.7, 0.86, 1], 0.1 * day);
    bot = mix3(bot, [0.96, 0.94, 0.9], 0.1 * day);
    seasonCol = [0.86, 0.92, 0.88];
  } else {
    top = mix3(top, [0.32, 0.64, 1], 0.08 * day);
    bot = mix3(bot, [1, 0.96, 0.82], 0.07 * day);
    seasonCol = [0.95, 0.92, 0.78];
  }
  if (W.uSeason) W.uSeason.value.set(...seasonCol);
  W.sky.material.uniforms.top.value.set(...top); W.sky.material.uniforms.bot.value.set(...bot);
  if (W.sky.material.uniforms.uSeason && W.uSeason) W.sky.material.uniforms.uSeason.value.copy(W.uSeason.value);
  W.sky.material.uniforms.uDay.value = day; W.sky.material.uniforms.uDusk.value = dusk; W.sky.material.uniforms.uRain.value = rain;
  W.sky.material.uniforms.uCloud.value = (W.lowFx && !W._pretty) || !W.motion ? 0.25 : 1;
  const under = burrowing(); W.sky.material.uniforms.uUnder.value = under ? 1 : 0;
  const pose = sunPose(h, day);
  if (!under) {
    W.scene.fog.color.setRGB(bot[0], bot[1], bot[2], THREE.SRGBColorSpace); W.renderer.setClearColor(W.scene.fog.color);
    // slightly closer fog at dusk and in rain for atmosphere
    const seasonFog = sea.name === 'winter' ? 0.88 : sea.name === 'autumn' ? 0.93 : 1;
    const fogNear = lerp(22, 46, day) * (dusk > 0.3 ? 0.8 : 1) * (rain ? 0.7 : 1) * seasonFog;
    const fogFar = lerp(92, 158, day) * (dusk > 0.3 ? 0.84 : 1) * (rain ? 0.82 : 1) * seasonFog;
    W.scene.fog.near = fogNear; W.scene.fog.far = fogFar;
    W.common.uFog.value.set(...bot); W.common.uFogNear.value = fogNear; W.common.uFogFar.value = fogFar;
    W.hemi.intensity = lerp(0.52, 1.18, day) * (rain ? 0.9 : 1);
    W.hemi.color.setRGB(...mix3(mix3(raw(0x7b88d8), raw(0xe8f4ff), day), raw(0xffc8a0), dusk * 0.45), THREE.SRGBColorSpace);
    W.sun.intensity = lerp(0.28, 1.85, day) * (rain ? 0.68 : 1) * (dusk > 0.4 ? 1.08 : 1);
    const sunCol = mix3(mix3(raw(0x9aa8ff), raw(0xfff3dc), day), raw(0xff9a58), dusk * 0.72);
    W.sun.color.setRGB(...(sea.name === 'winter' ? mix3(sunCol, [0.82, 0.9, 1], 0.22 * day) : sea.name === 'autumn' ? mix3(sunCol, [1, 0.82, 0.58], 0.2 * day) : sunCol), THREE.SRGBColorSpace);
    W.sun.position.set(pose.x, pose.y, pose.z);
    W.uSunDir.value.set(pose.x, Math.max(4, pose.y), pose.z).normalize();
    W.uSunCol.value.set(W.sun.color.r, W.sun.color.g, W.sun.color.b);
    W.uHemiSky.value.set(W.hemi.color.r, W.hemi.color.g, W.hemi.color.b);
    const gnd = mix3(mix3(raw(0x1e2a48), raw(0x6b8a4a), day), raw(0x8a5a30), dusk * 0.4);
    W.uHemiGnd.value.set(...(sea.name === 'winter' ? mix3(gnd, [0.36, 0.44, 0.42], 0.28 * day) : sea.name === 'autumn' ? mix3(gnd, [0.55, 0.36, 0.18], 0.28 * day) : sea.name === 'spring' ? mix3(gnd, [0.4, 0.58, 0.34], 0.16 * day) : gnd));
  } else applyUnderFog();
  if (W.uWet) W.uWet.value = under ? 0 : rain;
  if (W.pondU) { W.pondU.uDay.value = day; if (W.pondU.uRain) W.pondU.uRain.value = rain; }
  if (W.plotGlow?.material?.uniforms) {
    const gcol = mix3(mix3(raw(0xa8b8ff), raw(0xfff0b8), day), raw(0xffb078), dusk * 0.7);
    W.plotGlow.material.uniforms.uCol.value.set(...gcol);
    W.plotGlow.material.uniforms.uOp.value = under ? 0 : (0.16 + day * 0.12 + dusk * 0.1) * (rain ? 0.7 : 1);
  }
  if (W.plotWash?.material?.uniforms) {
    const wcol = mix3(mix3(raw(0x8a9ad0), raw(0xffe7a8), day), raw(0xff9a58), dusk * 0.55);
    W.plotWash.material.uniforms.uCol.value.set(...wcol);
    W.plotWash.material.uniforms.uOp.value = under ? 0 : (0.07 + day * 0.05 + dusk * 0.06) * (rain ? 0.65 : 1);
  }
  W.stars.material.opacity = clamp(1 - day * 1.45, 0, 1);
  const mid = W.camera?.position || { x: 0, y: 8, z: 0 };
  if (W.moon) {
    W.moon.visible = !under;
    W.moon.material.opacity = under ? 0 : clamp(1 - day * 1.25, 0, 0.95);
    W.moon.position.set(-pose.x * 0.7, Math.max(40, 180 - pose.y), -pose.z * 0.7);
  }
  if (W.sunGlow) {
    W.sunGlow.visible = !under && day > 0.05;
    W.sunGlow.position.set(pose.x, pose.y, pose.z);
    W.sunGlow.material.color.setRGB(...mix3(raw(0xffe7b0), raw(0xff9a4a), dusk));
    W.sunGlow.material.opacity = under ? 0 : (day * (rain ? 0.28 : 0.5) + dusk * (rain ? 0.2 : 0.5)) * (W.lowFx && !W._pretty ? 0.45 : 1);
    const sc = 48 + dusk * 36 + day * 16;
    W.sunGlow.scale.set(sc, sc, 1);
  }
  if (W.mist) {
    const mistOn = !under && W.motion && !(W.lowFx && !W._pretty) && (dusk > 0.15 || rain > 0.3 || day < 0.25);
    W.mist.visible = mistOn;
    const op = mistOn ? (dusk * 0.16 + rain * 0.12 + (day < 0.25 ? 0.1 : 0)) : 0;
    W.mist.children.forEach((m, i) => {
      m.material.uniforms.uOp.value = op * (1 - i * 0.2);
      m.material.uniforms.uCol.value.set(...mix3(bot, [0.95, 0.9, 0.86], dusk));
      const ang = W.t * 0.05 + i * 2.1;
      m.position.set((W.pos?.x || 0) + Math.cos(ang) * (6 + i * 5), 1.1 + i * 0.6, (W.pos?.y || 0) + Math.sin(ang) * (6 + i * 5));
      m.lookAt(mid.x, m.position.y, mid.z);
    });
  }
  W.common.uLight.value = lerp(0.68, 1.04, day) * (rain && !under ? 0.86 : 1);
  if (W.memInside) applyMemRoomSky();
}

// ---------------- frame loop ----------------
function resize() {
  if (!W?.renderer || !W.camera) return;
  const r = W.root.getBoundingClientRect(), w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
  W.size = { w, h };
  W.camera.aspect = w / Math.max(1, h); W.camera.fov = w < h ? 60 : 52; W.camera.updateProjectionMatrix(); W.dist = clampZoom(W.dist);
  try { W.renderer.setSize(w, h, false); }
  catch {
    try {
      W.pr = 1; W.lowFx = true; W._pretty = false;
      if (W.quality === 'high' || W.quality === 'med') { W.quality = 'low'; try { localStorage.setItem('world:quality', 'low'); } catch {} }
      W.renderer.setPixelRatio(1); W.renderer.setSize(w, h, false);
      toast('Switched to Low quality — this device was running out of graphics memory');
    } catch {}
  }
  if (W.overOn) try { drawOverview(); } catch {}
}
function camBlocked(tx, ty, tz, T) {
  let hit = 1;
  const dx = tx - T.x, dy = ty - T.y, dz = tz - T.z;
  for (const t of [0.28, 0.48, 0.68, 0.86, 1]) {
    const x = T.x + dx * t, y = T.y + dy * t, z = T.z + dz * t;
    near(x, z, (c) => {
      if (!c.tree && !c.sign) return;
      const rad = (c.r || 0.5) + 0.5, top = (c.h || 2) + 0.25;
      if (Math.hypot(x - c.x, z - c.z) < rad && y < top) hit = Math.min(hit, Math.max(0.2, t - 0.12));
    });
    if (!W.memInside) {
      for (const col of W.memorial?.doorCols || []) {
        const rad = (col.r || 0.38) + 0.55, top = (col.h || 3.5) + 0.3;
        if (Math.hypot(x - col.x, z - col.z) < rad && y < top) hit = Math.min(hit, Math.max(0.2, t - 0.12));
      }
    }
  }
  return hit;
}
function placeCam(k) {
  if (W.camHold) {
    const h = W.camHold;
    W.camera.position.set(h.px, h.py, h.pz);
    W.camera.lookAt(h.lx, h.ly, h.lz);
    return;
  }
  const packed = (() => { const G = W.grid; if (!G) return 0; const gx = Math.round(W.pos.x) - G.x0, gz = Math.round(W.pos.y) - G.z0, v = gx >= 0 && gz >= 0 && gx < G.w && gz < G.h ? G.a[gz * G.w + gx] : 0; return v > 0 ? (W.L.plots[v - 1].n >= 8 ? 1 : 0.35) : 0; })();
  const dug = burrowing(), pitch = clamp(W.pitch + packed * 0.08, dug ? 0.16 : 0.16, dug ? 0.92 : 1.3);
  const distUse = (W.distCur == null ? W.dist : W.distCur);
  const close = dug ? 0 : 1 - smooth(2.3, 7.6, distUse);
  const d = (dug ? Math.min(distUse, 6.4) : distUse) + packed * 0.8 * (1 - close * 0.5), T = W.camT, cp = Math.cos(pitch);
  let tx = T.x + Math.sin(W.yaw) * cp * d, tz = T.z + Math.cos(W.yaw) * cp * d;
  let ty = T.y + Math.sin(pitch) * d + (dug ? 0 : packed * 0.5 * (1 - close)) - close * 0.15;
  if (dug) {
    const pdp = Math.hypot(tx - W.L.pond.x, tz - W.L.pond.z);
    let roof = heightAt(tx, tz) - 0.55;
    if (pdp < POND_R + 3.2) roof = Math.min(roof, -0.95 - Math.max(0, (POND_R + 1.0 - pdp) * 0.28));
    const floor = Math.max(-BURROW_MAX + 0.35, heightAt(W.pos.x, W.pos.y) - Math.max(W.depth, 0.8) + 0.15);
    ty = Math.min(Math.max(ty, floor), roof);
  } else {
    const lift = (x, z) => heightAt(x, z) + 0.7;
    ty = Math.max(ty, lift(tx, tz));
    for (const t of [0.35, 0.65]) {
      const mx = T.x + (tx - T.x) * t, mz = T.z + (tz - T.z) * t, ly = T.y + (ty - T.y) * t, want = lift(mx, mz);
      if (ly < want) ty += (want - ly) / Math.max(t, 0.2);
    }
    const frac = camBlocked(tx, ty, tz, T);
    if (frac < 0.999) {
      tx = T.x + (tx - T.x) * frac;
      ty = T.y + (ty - T.y) * frac;
      tz = T.z + (tz - T.z) * frac;
      ty = Math.max(ty, heightAt(tx, tz) + 0.7);
    }
  }
  const c = W.camera.position; c.set(lerp(c.x, tx, k), lerp(c.y, ty, k), lerp(c.z, tz, k));
  if (W.shake > 0 && W.motion) { c.y += (Math.random() - 0.5) * W.shake; W.shake = Math.max(0, W.shake - 0.025); }
  W.camera.lookAt(T.x, T.y, T.z);
}

function memorialWanted() {
  if (!MEMORIAL_ENABLED) return false;
  try {
    const q = new URLSearchParams(location.search);
    if (q.get('memorial') === '0' || q.get('memorial') === 'off') return false;
  } catch {}
  return true;
}
function memorialOpenQuery() {
  try {
    const q = new URLSearchParams(location.search);
    const v = q.get('memorial');
    return v === '1' || v === 'room' || v === 'on';
  } catch { return false; }
}

const MEM_ROOM_R = 15.2;
const MEM_SHELLS = [
  { r: 4.15, y: 2.25, spd: 0.10, wob: 0.16 },
  { r: 5.85, y: 3.45, spd: -0.085, wob: 0.20 },
  { r: 7.55, y: 2.70, spd: 0.07, wob: 0.18 },
  { r: 9.35, y: 4.15, spd: -0.075, wob: 0.22 },
  { r: 11.15, y: 3.05, spd: 0.055, wob: 0.19 },
];
const MEM_VS = `
attribute vec3 iPos; attribute vec4 iRect; attribute vec2 iSize; attribute vec4 iAnim; attribute vec4 iTint; attribute vec2 iMisc;
uniform float uTime, uHide;
varying vec2 vUv; varying float vHide; varying vec4 vTint; varying float vNightOk;
void main(){
  vec3 right = vec3(viewMatrix[0][0], 0.0, viewMatrix[2][0]);
  if (dot(right, right) < 1e-6) right = vec3(1.0, 0.0, 0.0);
  else right = normalize(right);
  vec3 up = vec3(0.0, 1.0, 0.0);
  float bob = sin(uTime * 0.65 + iAnim.x) * iAnim.w;
  vec3 p = iPos + right * (position.x * iSize.x) + up * (position.y * iSize.y + bob);
  vUv = iRect.xy + iRect.zw * uv;
  vHide = abs(iMisc.x - uHide) < 0.5 ? 1.0 : 0.0;
  vTint = iTint; vNightOk = iMisc.y;
  gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
}`;
const MEM_FS = `
uniform sampler2D uDay, uNightTex;
uniform float uNight, uLight;
varying vec2 vUv; varying float vHide; varying vec4 vTint; varying float vNightOk;
void main(){
  if (vHide > 0.5) discard;
  vec4 d = texture2D(uDay, vUv);
  vec4 n = texture2D(uNightTex, vUv);
  vec4 t = mix(d, n, uNight * vNightOk);
  if (t.a < 0.14) discard;
  gl_FragColor = vec4(t.rgb * vTint.rgb * uLight, t.a);
}`;

function listMemorialSpirits() {
  const out = [];
  const byId = W.app?.byId?.();
  if (!byId) return out;
  for (const p of byId.values()) {
    if (p && p.seg === 'reveal') out.push(p);
  }
  out.sort((a, b) => a.i - b.i);
  return out;
}
function spiritSigOf(list) {
  if (!list || !list.length) return '0';
  return list.length + ':' + list[0].i + ':' + list[list.length - 1].i + ':' + (list[list.length >> 1]?.i || 0);
}
function doorSpot() {
  const p = W.L.pond, cands = [
    { x: p.x + 3.8, z: p.z + POND_R + 4.35 },
    { x: p.x, z: p.z + POND_R + 4.65 },
    { x: p.x - 3.5, z: p.z + POND_R + 4.35 },
    { x: p.x + 5.4, z: p.z + POND_R + 5.3 },
  ];
  const G = W.grid;
  const blocked = (x, z) => {
    if (Math.hypot(x - p.x, z - p.z) < POND_R + 1.7) return true;
    if (!G) return false;
    const gx = Math.round(x) - G.x0, gz = Math.round(z) - G.z0;
    return gx >= 0 && gz >= 0 && gx < G.w && gz < G.h && G.a[gz * G.w + gx] > 0;
  };
  for (const c of cands) if (!blocked(c.x, c.z)) return { x: c.x, z: c.z, yaw: 0 };
  return { x: cands[0].x, z: cands[0].z, yaw: 0 };
}
function memRoomOrigin() {
  const B = W.L?.bounds || { maxZ: 80 };
  return { x: 0, y: 0, z: Math.max((B.maxZ || 0) + 170, 300) };
}
function memFx() {
  if (W.memFx) return W.memFx;
  W.memFx = { plaque: makePlaqueTex(), glow: makeGlowTex(), doorGlow: makeDoorGlowTex(), sign: makeMemSignTex() };
  return W.memFx;
}
function disposeMemorial() {
  const m = W?.memorial; if (!m) return;
  if (W.memInside) {
    W.memInside = false;
    W.root?.classList.remove('mem-room');
    try { restoreMemGardenLook(true); } catch {}
  }
  const keep = new Set([W.memorialTex, W.memFx?.plaque, W.memFx?.spirit, W.memFx?.glow, W.memFx?.doorGlow, W.memFx?.sign]);
  const drop = (o) => {
    if (!o) return;
    o.parent?.remove(o);
    o.traverse?.((n) => {
      n.geometry?.dispose?.();
      const mat = n.material;
      const mats = mat ? (Array.isArray(mat) ? mat : [mat]) : [];
      for (const mt of mats) {
        if (mt?.map && !keep.has(mt.map) && mt.map !== W.memorialTex) mt.map.dispose?.();
        mt?.dispose?.();
      }
    });
  };
  drop(m.doorRoot); drop(m.room);
  W.memorial = null;
}
function makePlaqueTex() {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 512;
  const g = c.getContext('2d');
  g.fillStyle = '#1a1612'; g.fillRect(0, 0, 1024, 512);
  g.fillStyle = '#c4a46a'; g.fillRect(18, 18, 988, 476);
  g.fillStyle = '#2a2418'; g.fillRect(28, 28, 968, 456);
  g.fillStyle = '#f3ead2'; g.font = '700 52px Georgia, "Times New Roman", serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('Warren Buffett', 512, 200);
  g.font = '600 36px Georgia, "Times New Roman", serif';
  g.fillStyle = '#e0d2b0';
  g.fillText('1930–2026', 512, 280);
  g.font = '500 22px ui-sans-serif, system-ui, sans-serif';
  g.fillStyle = '#b7aa90';
  g.fillText('Portrait: U.S. International Trade Administration, 2015. Public domain.', 512, 390);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; W.tex.push(t); return t;
}
function makeGlowTex() {
  const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d');
  const gr = g.createRadialGradient(128, 128, 8, 128, 128, 128);
  gr.addColorStop(0, 'rgba(255, 228, 180, 0.95)');
  gr.addColorStop(0.35, 'rgba(232, 196, 130, 0.4)');
  gr.addColorStop(1, 'rgba(232, 196, 130, 0)');
  g.fillStyle = gr; g.fillRect(0, 0, 256, 256);
  const t = new THREE.CanvasTexture(c); t.needsUpdate = true; W.tex.push(t); return t;
}
function makeDoorGlowTex() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 384; const g = c.getContext('2d');
  const gr = g.createRadialGradient(128, 200, 10, 128, 200, 200);
  gr.addColorStop(0, 'rgba(255, 232, 196, 0.85)');
  gr.addColorStop(0.4, 'rgba(220, 190, 130, 0.28)');
  gr.addColorStop(1, 'rgba(220, 190, 130, 0)');
  g.fillStyle = gr; g.fillRect(0, 0, 256, 384);
  const t = new THREE.CanvasTexture(c); t.needsUpdate = true; W.tex.push(t); return t;
}
function makeMemSignTex() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 160; const g = c.getContext('2d');
  g.fillStyle = '#2c2418'; g.fillRect(0, 0, 512, 160);
  g.strokeStyle = '#c4a46a'; g.lineWidth = 10; g.strokeRect(8, 8, 496, 144);
  g.fillStyle = '#f3ead2'; g.font = '700 72px Georgia, "Times New Roman", serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('Memorial', 256, 84);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; W.tex.push(t); return t;
}
function makeDomeTex() {
  const c = document.createElement('canvas'); c.width = 8; c.height = 256; const g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, 0, 256);
  gr.addColorStop(0, '#14101c');
  gr.addColorStop(0.45, '#3a3028');
  gr.addColorStop(0.78, '#8a7a68');
  gr.addColorStop(1, '#c8b89a');
  g.fillStyle = gr; g.fillRect(0, 0, 8, 256);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true; t.wrapS = THREE.ClampToEdgeWrapping; t.wrapT = THREE.ClampToEdgeWrapping; W.tex.push(t); return t;
}
function memStone() { return new THREE.MeshLambertMaterial({ color: 0x8a7d6c, emissive: 0x1a1612, emissiveIntensity: 0.12 }); }
function memWood() { return new THREE.MeshLambertMaterial({ color: 0x5c4630, emissive: 0x1a1208, emissiveIntensity: 0.08 }); }
function applyMemTex(mesh, tex) {
  if (!mesh || !tex) return;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, W.renderer?.capabilities?.getMaxAnisotropy?.() || 1);
  mesh.material.map = tex; mesh.material.needsUpdate = true;
  if (W.memorial) W.memorial.loaded = true;
}
function loadMemorialPortrait(mesh) {
  if (!mesh) return;
  if (W.memorialTex) { applyMemTex(mesh, W.memorialTex); return; }
  if (W.memorialTexLoad) return;
  W.memorialTexLoad = true;
  new THREE.TextureLoader().load('/memorial/buffett.webp', (tex) => {
    W.memorialTex = tex; applyMemTex(mesh, tex);
  }, undefined, () => {
    const c = document.createElement('canvas'); c.width = 411; c.height = 560; const g = c.getContext('2d');
    g.fillStyle = '#2a2418'; g.fillRect(0, 0, 411, 560);
    g.fillStyle = '#e8dcc0'; g.font = '600 28px Georgia, serif'; g.textAlign = 'center';
    g.fillText('Warren Buffett', 205, 280);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.needsUpdate = true; W.tex.push(tex);
    W.memorialTex = tex; applyMemTex(mesh, tex);
    if (W.memorial) W.memorial.fallback = true;
  });
}
function buildMemDoor(spot) {
  const root = new THREE.Group(); root.name = 'memorial-door'; root.position.set(spot.x, 0, spot.z);
  const stone = memStone(), wood = memWood();
  const pillarL = new THREE.Mesh(new THREE.BoxGeometry(0.42, 3.5, 0.52), stone);
  pillarL.position.set(-1.28, 1.75, 0); pillarL.castShadow = false;
  const pillarR = pillarL.clone(); pillarR.position.x = 1.28;
  const lintel = new THREE.Mesh(new THREE.BoxGeometry(3.15, 0.38, 0.58), stone);
  lintel.position.set(0, 3.42, 0);
  const cap = new THREE.Mesh(new THREE.BoxGeometry(3.45, 0.16, 0.7), wood);
  cap.position.set(0, 3.68, 0);
  const step = new THREE.Mesh(new THREE.BoxGeometry(2.7, 0.08, 0.9), stone);
  step.position.set(0, 0.04, 0.05);
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(2.05, 3.15), new THREE.MeshBasicMaterial({
    map: memFx().doorGlow, transparent: true, opacity: 0.42, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
  }));
  glow.position.set(0, 1.65, 0);
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.35, 0.42), new THREE.MeshBasicMaterial({ map: memFx().sign, transparent: false, toneMapped: false }));
  sign.position.set(0, 3.95, 0.32);
  root.add(pillarL, pillarR, lintel, cap, step, glow, sign);
  return { root, glow, cols: [
    { x: spot.x - 1.28, z: spot.z, r: 0.38, h: 3.5 },
    { x: spot.x + 1.28, z: spot.z, r: 0.38, h: 3.5 },
  ] };
}
function buildMemRoom(origin) {
  const room = new THREE.Group(); room.name = 'memorial-room'; room.position.set(origin.x, 0, origin.z); room.visible = false;
  const cols = [];
  const stone = memStone(), wood = memWood();
  const floor = new THREE.Mesh(new THREE.CircleGeometry(MEM_ROOM_R + 0.4, 48), new THREE.MeshLambertMaterial({ color: 0xc4b49a, emissive: 0x2a2418, emissiveIntensity: 0.06 }));
  floor.rotation.x = -Math.PI / 2; floor.position.y = 0;
  const ring = new THREE.Mesh(new THREE.TorusGeometry(MEM_ROOM_R + 0.15, 0.18, 8, 48), stone);
  ring.rotation.x = Math.PI / 2; ring.position.y = 0.12;
  const pool = new THREE.Mesh(new THREE.CircleGeometry(4.4, 40), new THREE.MeshBasicMaterial({ color: 0x5a7e96, transparent: true, opacity: 0.42, toneMapped: false }));
  pool.rotation.x = -Math.PI / 2; pool.position.y = 0.05;
  room.add(floor, ring, pool);
  const nCol = 8;
  for (let i = 0; i < nCol; i++) {
    const a = (i / nCol) * Math.PI * 2 + Math.PI / nCol;
    const x = Math.cos(a) * (MEM_ROOM_R - 0.55), z = Math.sin(a) * (MEM_ROOM_R - 0.55);
    const col = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.36, 5.2, 10), stone);
    col.position.set(x, 2.6, z);
    const cap = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.18, 10), wood);
    cap.position.set(x, 5.28, z);
    room.add(col, cap);
    cols.push({ x: origin.x + x, z: origin.z + z, r: 0.4, h: 5.3 });
  }
  const dome = new THREE.Mesh(new THREE.SphereGeometry(21.5, 32, 20, 0, Math.PI * 2, 0, Math.PI / 2), new THREE.MeshBasicMaterial({
    map: makeDomeTex(), side: THREE.BackSide, depthWrite: true, toneMapped: false, color: 0xffffff,
  }));
  dome.position.y = 0.02; room.add(dome);
  const starN = 280, starPos = new Float32Array(starN * 3);
  for (let i = 0; i < starN; i++) {
    const a = Math.random() * Math.PI * 2, el = 0.18 + Math.random() * 1.2;
    const r = 19.6;
    starPos[i * 3] = Math.cos(a) * Math.sin(el) * r;
    starPos[i * 3 + 1] = Math.cos(el) * r + 0.4;
    starPos[i * 3 + 2] = Math.sin(a) * Math.sin(el) * r;
  }
  const starGeo = new THREE.BufferGeometry(); starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3));
  const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xf2ead8, size: 0.07, transparent: true, opacity: 0, depthWrite: false, toneMapped: false }));
  room.add(stars);
  const aspect = 411 / 560, ph = 2.55, pw = ph * aspect;
  const portrait = new THREE.Mesh(new THREE.PlaneGeometry(pw, ph), new THREE.MeshBasicMaterial({ color: 0xe8dcc0, toneMapped: false }));
  const frameG = new THREE.Group();
  const frameMat = new THREE.MeshLambertMaterial({ color: 0x4a3824, emissive: 0x1a1008, emissiveIntensity: 0.1 });
  const t = 0.09, d = 0.1;
  const top = new THREE.Mesh(new THREE.BoxGeometry(pw + t * 2, t, d), frameMat);
  const bot = top.clone(); top.position.y = ph / 2 + t / 2; bot.position.y = -ph / 2 - t / 2;
  const left = new THREE.Mesh(new THREE.BoxGeometry(t, ph, d), frameMat);
  const right = left.clone(); left.position.x = -pw / 2 - t / 2; right.position.x = pw / 2 + t / 2;
  portrait.position.z = 0.02;
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(pw * 2.4, ph * 2.2), new THREE.MeshBasicMaterial({
    map: memFx().glow, transparent: true, opacity: 0.52, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false, side: THREE.DoubleSide,
  }));
  glow.position.z = -0.15;
  const plaque = new THREE.Mesh(new THREE.PlaneGeometry(2.55, 1.28), new THREE.MeshBasicMaterial({ map: memFx().plaque, toneMapped: false, transparent: false }));
  plaque.position.set(0, -ph / 2 - 0.95, 0.04);
  frameG.add(top, bot, left, right, portrait, glow, plaque);
  frameG.position.set(0, 3.35, 0);
  room.add(frameG);
  const exitZ = -(MEM_ROOM_R - 1.55);
  const eL = new THREE.Mesh(new THREE.BoxGeometry(0.38, 3.2, 0.46), stone); eL.position.set(-1.22, 1.6, exitZ);
  const eR = eL.clone(); eR.position.x = 1.22;
  const eLint = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.32, 0.5), stone); eLint.position.set(0, 3.22, exitZ);
  const eGlow = new THREE.Mesh(new THREE.PlaneGeometry(1.95, 2.95), new THREE.MeshBasicMaterial({
    map: memFx().doorGlow, transparent: true, opacity: 0.4, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide, toneMapped: false,
  }));
  eGlow.position.set(0, 1.55, exitZ);
  const eSign = new THREE.Mesh(new THREE.PlaneGeometry(1.15, 0.36), new THREE.MeshBasicMaterial({ map: memFx().sign, toneMapped: false }));
  eSign.position.set(0, 3.58, exitZ + (exitZ > 0 ? 0.28 : -0.28));
  room.add(eL, eR, eLint, eGlow, eSign);
  cols.push({ x: origin.x - 1.22, z: origin.z + exitZ, r: 0.36, h: 3.2 }, { x: origin.x + 1.22, z: origin.z + exitZ, r: 0.36, h: 3.2 });
  loadMemorialPortrait(portrait);
  return { room, floor, dome, stars, frameG, portrait, glow, plaque, exitGlow: eGlow, cols, exit: { x: origin.x, z: origin.z + exitZ }, ph };
}
function ensureMemorial() {
  if (!memorialWanted() || !W?.scene || !W.L) return;
  if (!memorialWanted()) { disposeMemorial(); return; }
  const door = doorSpot(), origin = memRoomOrigin();
  const m0 = W.memorial;
  const doorKey = door.x.toFixed(2) + ',' + door.z.toFixed(2);
  const roomKey = origin.x.toFixed(1) + ',' + origin.z.toFixed(1);
  if (m0 && m0.doorKey === doorKey && m0.roomKey === roomKey && m0.doorRoot && m0.room) {
    refreshMemSpirits();
    return;
  }
  const keepInside = !!W.memInside;
  disposeMemorial();
  const builtDoor = buildMemDoor(door);
  const builtRoom = buildMemRoom(origin);
  W.scene.add(builtDoor.root, builtRoom.room);
  if (W.camera && origin.z + 40 > (W.camera.far || 420)) W.camera.far = origin.z + 80;
  W.memorial = {
    doorRoot: builtDoor.root, doorGlow: builtDoor.glow, room: builtRoom.room,
    floor: builtRoom.floor, dome: builtRoom.dome, stars: builtRoom.stars,
    frameG: builtRoom.frameG, portrait: builtRoom.portrait, glow: builtRoom.glow, plaque: builtRoom.plaque,
    exitGlow: builtRoom.exitGlow, doorCols: builtDoor.cols || [], roomCols: builtRoom.cols || [], cols: builtRoom.cols || [],
    door, exit: builtRoom.exit, roomPos: origin, doorKey, roomKey,
    x: door.x, y: 1.7, z: door.z,
    loaded: !!W.memorialTex, fallback: false, ang: 0, _uiT: 0, _glowK: -1,
    spiritMesh: null, orbits: [], posArr: null, spiritN: 0, spiritSig: '',
  };
  if (keepInside) {
    W.memInside = true;
    W.root?.classList.add('mem-room');
    applyMemRoomLook();
  }
  refreshMemSpirits();
  syncMemLegend();
}
function refreshMemSpirits() {
  const m = W?.memorial; if (!m?.room) return;
  const list = listMemorialSpirits();
  const sig = spiritSigOf(list);
  const at = W.atl?.reveal;
  const day = at?.d, night = at?.n || at?.d;
  if (m.spiritSig === sig && m.spiritMesh && day) {
    const u = m.spiritMesh.material?.uniforms;
    if (u) { if (u.uDay) u.uDay.value = day; if (u.uNightTex) u.uNightTex.value = night || day; }
    return;
  }
  if (m.spiritMesh) {
    m.room.remove(m.spiritMesh);
    m.spiritMesh.geometry?.dispose?.();
    m.spiritMesh.material?.dispose?.();
    m.spiritMesh = null;
  }
  m.orbits = []; m.posArr = null; m.spiritN = 0; m.spiritSig = sig;
  const n = list.length;
  if (!n || !day) return;
  const A = W.app?.atlas?.(), sg = A?.segments?.reveal;
  const texImg = day?.image, tw = texImg?.naturalWidth || texImg?.width || 0, th = texImg?.naturalHeight || texImg?.height || 0;
  const P = new Float32Array(n * 3), R = new Float32Array(n * 4), S = new Float32Array(n * 2), An = new Float32Array(n * 4), Tn = new Float32Array(n * 4), X = new Float32Array(n * 2);
  const orbits = [];
  let written = 0;
  const sc = (SCALE.reveal || 0.048) * 0.36;
  for (let i = 0; i < n; i++) {
    const p = list[i];
    const hit = atlasHit(p), cell = hit?.cell, use = hit?.sg || sg;
    if (!cell || !use || !(use.w > 0) || !(use.h > 0)) continue;
    if (tw && th && (tw !== use.w || th !== use.h)) continue;
    const [x, y, cw, ch] = cell;
    if (!(cw > 0) || !(ch > 0) || x < 0 || y < 0 || x + cw > use.w + 0.5 || y + ch > use.h + 0.5) continue;
    const k = written;
    R.set([(x + 0.02) / use.w, 1 - (y + ch - 0.02) / use.h, (cw - 0.04) / use.w, (ch - 0.04) / use.h], k * 4);
    S.set([cw * sc, ch * sc], k * 2);
    const shell = MEM_SHELLS[k % MEM_SHELLS.length];
    const inShell = Math.floor(k / MEM_SHELLS.length);
    const perShell = Math.ceil(n / MEM_SHELLS.length);
    const ph = (hash32(p.i) % 6283) / 1000;
    const a0 = (inShell / Math.max(1, perShell)) * Math.PI * 2 + (k % MEM_SHELLS.length) * 0.37 + ph * 0.15;
    const r = shell.r + ((hash32(p.i * 13) % 1000) / 1000 - 0.5) * 0.35;
    const y0 = shell.y + ((hash32(p.i * 29) % 1000) / 1000 - 0.5) * 0.55;
    const spd = shell.spd * (0.88 + (hash32(p.i * 7) % 1000) / 1000 * 0.24);
    const wob = shell.wob * 0.85;
    An.set([ph, 0, 0, wob * 0.55], k * 4);
    Tn.set([1, 1, 1, 0], k * 4);
    X.set([p.i, cell[5] ? 1 : 0], k * 2);
    const cx = m.roomPos.x, cz = m.roomPos.z;
    P.set([cx + Math.cos(a0) * r, y0, cz + Math.sin(a0) * r], k * 3);
    orbits.push({ id: p.i, a: a0, r, y: y0, spd, wob, ph, x: P[k * 3], z: P[k * 3 + 2], hy: y0, h: ch * sc });
    written++;
  }
  if (!written) return;
  const geo = new THREE.InstancedBufferGeometry();
  const base = new THREE.PlaneGeometry(1, 1); base.translate(0, 0.5, 0);
  geo.index = base.index.clone(); geo.setAttribute('position', base.attributes.position.clone()); geo.setAttribute('uv', base.attributes.uv.clone());
  base.dispose();
  geo.instanceCount = written;
  geo.setAttribute('iPos', new THREE.InstancedBufferAttribute(P, 3));
  geo.setAttribute('iRect', new THREE.InstancedBufferAttribute(R, 4));
  geo.setAttribute('iSize', new THREE.InstancedBufferAttribute(S, 2));
  geo.setAttribute('iAnim', new THREE.InstancedBufferAttribute(An, 4));
  geo.setAttribute('iTint', new THREE.InstancedBufferAttribute(Tn, 4));
  geo.setAttribute('iMisc', new THREE.InstancedBufferAttribute(X, 2));
  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uTime: W.common.uTime, uHide: W.common.uHide, uNight: W.common.uNight, uLight: W.common.uLight,
      uDay: { value: day }, uNightTex: { value: night || day },
    },
    vertexShader: MEM_VS, fragmentShader: MEM_FS,
    transparent: true, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false; mesh.name = 'memorial-spirits';
  m.room.add(mesh);
  m.spiritMesh = mesh; m.orbits = orbits; m.posArr = P; m.spiritN = written; m.spiritSig = sig;
  try { if (W.renderer && W.camera) W.renderer.compile(m.room, W.camera); } catch {}
}
function tickMemSpirits(dt) {
  const m = W.memorial; if (!m?.spiritMesh || !m.orbits?.length || !m.posArr) return;
  const arr = m.posArr, n = m.orbits.length, motion = W.motion, cx = m.roomPos.x, cz = m.roomPos.z;
  const t = W.t;
  for (let i = 0; i < n; i++) {
    const o = m.orbits[i];
    if (motion) o.a += o.spd * dt;
    const x = cx + Math.cos(o.a) * o.r, z = cz + Math.sin(o.a) * o.r;
    const y = o.y + (motion ? Math.sin(t * 0.65 + o.ph) * o.wob : 0);
    arr[i * 3] = x; arr[i * 3 + 1] = y; arr[i * 3 + 2] = z;
    o.x = x; o.z = z; o.hy = y;
  }
  m.spiritMesh.geometry.attributes.iPos.needsUpdate = true;
}
function memGardenItems() {
  const extra = [];
  if (W.meshes) for (const s of ['seed', 'plant', 'reveal']) if (W.meshes[s]) extra.push(W.meshes[s]);
  return [
    W.lilyPads, W.lilyBuds, W.grassTufts, W.flowers, W.pond, W.pondRim, W.pondUnder,
    W.pineTrees, W.roundTrees, W.rocks, W.benchesMesh, W.plotSigns, W.plotSoil, W.plotEdge,
    W.ground, W.thirstMesh, W.mist, W.ring, W.burst, W.ribbon, W.splash, W.mound, W.shadow, W.drop,
    W.sunGlow, W.underCap, W.pondWall, W.pondPlug, W.pondLip, W.mole, W.skylight, W.shaft,
    W.plotGlow, W.plotWash, W.sky, W.stars, W.moon, W.rain, W.rainRipples, W.cloudMesh, W.dirt,
    W.pulse, W.underGrp, W.parts, ...(W.pulseMesh || []), ...extra,
  ].filter(Boolean);
}
function applyMemRoomLook() {
  if (!W?.memorial) return;
  for (const o of memGardenItems()) o.visible = false;
  if (W.memorial.doorRoot) W.memorial.doorRoot.visible = false;
  if (W.memorial.room) W.memorial.room.visible = true;
  W.root?.classList.add('mem-room');
  W.root?.classList.remove('under');
  if (W.common?.uUnder) W.common.uUnder.value = 0;
  applyMemRoomSky();
}
function applyMemRoomSky() {
  const m = W?.memorial; if (!m || !W.memInside) return;
  const day = W.skyDay ?? 1, dusk = W.skyDusk || 0, night = day < 0.4;
  if (W.sky) W.sky.visible = false;
  if (W.stars) W.stars.visible = false;
  if (W.moon) W.moon.visible = false;
  if (W.sunGlow) W.sunGlow.visible = false;
  if (W.mist) W.mist.visible = false;
  if (m.stars) m.stars.material.opacity = night ? 0.85 : dusk > 0.25 ? 0.28 : 0.0;
  if (m.floor) {
    m.floor.material.color.set(night ? 0x4a4338 : 0xc4b49a);
    m.floor.material.emissiveIntensity = night ? 0.14 : 0.05;
  }
  if (m.dome) m.dome.material.color.set(night ? 0x9aa3c4 : 0xffffff);
  if (W.scene?.fog) {
    if (!W._memFogSave) W._memFogSave = { near: W.scene.fog.near, far: W.scene.fog.far, color: W.scene.fog.color.clone(), bg: W.scene.background };
    W.scene.fog.near = 18; W.scene.fog.far = 34;
    W.scene.fog.color.set(night ? 0x16121c : 0xb8a890);
    W.scene.background = W.scene.fog.color;
  }
  if (W.common?.uLight) W.common.uLight.value = night ? 0.78 : 0.96;
}
function restoreMemGardenLook(quiet) {
  W.root?.classList.remove('mem-room');
  if (W.memorial?.room) W.memorial.room.visible = false;
  if (W.memorial?.doorRoot) W.memorial.doorRoot.visible = true;
  if (W._memFogSave && W.scene?.fog) {
    W.scene.fog.near = W._memFogSave.near;
    W.scene.fog.far = W._memFogSave.far;
    if (W._memFogSave.color) W.scene.fog.color.copy(W._memFogSave.color);
    W.scene.background = W._memFogSave.bg ?? null;
  }
  W._memFogSave = null;
  for (const o of memGardenItems()) {
    if (o === W.plotGlow || o === W.plotWash) continue;
    if (o === W.sky || o === W.stars || o === W.moon || o === W.sunGlow || o === W.mist) continue;
    o.visible = true;
  }
  if (!quiet) {
    try { applyUnderLook(); } catch {}
    try { updateSky(true); } catch {}
  }
}
function memFadeEl() { return W.root ? $('.wd-mem-fade', W.root) : null; }
function memFadeElOn() { const el = memFadeEl(); return !!(el && !el.hidden && el.classList.contains('on')); }
function playMemFade(then) {
  const el = memFadeEl();
  const finish = () => {
    if (!W) return;
    try { then(); } catch (err) { console.warn(err); }
    if (W) W.last = performance.now();
  };
  if (!el || !W.motion) { finish(); return; }
  el.hidden = false; el.setAttribute('aria-hidden', 'false');
  const t1 = window.setTimeout(() => {
    el.classList.add('on');
    const t2 = window.setTimeout(() => {
      finish();
      requestAnimationFrame(() => {
        el.classList.remove('on');
        window.setTimeout(() => { if (el) { el.hidden = true; el.setAttribute('aria-hidden', 'true'); } }, 480);
      });
    }, 420);
    if (W) W._memFadeT2 = t2;
  }, 30);
  if (W) W._memFadeT1 = t1;
}
function enterMemorial(opts = {}) {
  if (!memorialWanted() || !W || W.memInside || W.memBusy) return false;
  if (W.mode === 'form') return false;
  ensureMemorial();
  if (!W.memorial?.room) return false;
  if (W.intro) finishIntro(true);
  if (W.tour) finishTour(true);
  closeCard(); closeMemorialCard(); findMenu(false); closeSheet(); closePops();
  W.camHold = null; setCine?.(false);
  W.travel = null; W.vel.set(0, 0);
  W.memBusy = true;
  W.memReturn = { x: W.pos.x, z: W.pos.y, yaw: W.yaw, pitch: W.pitch, dist: W.dist, hover: W.hover || 0 };
  const go = () => {
    try {
      W.travel = null; W.sit = null; W.vel.set(0, 0); W.idle = 0; W.memView = false; W.flyIn = 0;
      W.depth = 0; W.burrowArmed = false;
      const c = W.memorial.roomPos;
      W.pos.set(c.x, c.z + 8.2);
      W.yaw = 0; W.pitch = 0.22; W.dist = clampZoom(W.size.w < W.size.h ? 10.5 : 9.2);
      W.memDoorCool = (W.t || 0) + 1.6;
      if (W.player?.style?.mode === 'float') { W.hover = 1.35; W.flyBias = 0; }
      else W.hover = 0;
      W.memInside = true;
      applyMemRoomLook();
      try { snapCam(); } catch {}
      W.last = performance.now();
      memNearUI();
      ensurePlayerVisible(true);
    } finally { W.memBusy = false; }
  };
  if (opts.instant || !W.motion) go();
  else playMemFade(go);
  return true;
}
function exitMemorial(opts = {}) {
  if (!W) return false;
  if (!W.memInside) return false;
  if (W.memBusy && !opts.force) return false;
  closeMemorialCard();
  W.travel = null; W.vel.set(0, 0);
  W.memBusy = true;
  const go = () => {
    try {
      const r = W.memReturn, d = W.memorial?.door;
      W.memInside = false;
      W.travel = null; W.vel.set(0, 0); W.sit = null;
      let x = r?.x, z = r?.z;
      if (x == null || z == null) { x = d ? d.x : 0; z = d ? d.z + 2.6 : 0; }
      if (d) {
        // Always stand on the front (south) of the garden door so the camera
        // is not left looking at the gate with the player behind it or in the room.
        if (Math.abs(x - d.x) < 2.4 && z < d.z + 1.6) z = d.z + 2.6;
      }
      W.pos.set(x, z);
      if (r) {
        W.yaw = r.yaw; W.pitch = r.pitch; W.dist = clampZoom(r.dist);
        if (W.player?.style?.mode === 'float') W.hover = Math.max(0.8, r.hover || 1.2);
        else W.hover = 0;
      } else {
        W.yaw = 0; W.pitch = 0.42;
        if (W.player?.style?.mode !== 'float') W.hover = 0;
      }
      W.depth = 0;
      W.memDoorCool = (W.t || 0) + 1.6;
      restoreMemGardenLook();
      try { snapCam(); } catch {}
      W.last = performance.now();
      memNearUI();
      ensurePlayerVisible(true);
    } finally { W.memBusy = false; }
  };
  if (opts.instant || !W.motion) go();
  else playMemFade(go);
  return true;
}
function maybeEnterMemorialQuery() {
  if (!W || W.memInside || W.memBusy || W._memAuto) return;
  if (W.mode === 'form' || !memorialWanted() || !memorialOpenQuery()) return;
  if (!W.memorial?.room || !W.player) return;
  W._memAuto = true;
  if (W.intro) finishIntro(true);
  if (W.tour) finishTour(true);
  enterMemorial({ instant: true });
  const d = W.memorial?.door;
  if (d) W.memReturn = { x: d.x, z: d.z + 2.6, yaw: 0, pitch: 0.42, dist: W.size.w < W.size.h ? 9.5 : 8.2, hover: W.hover || 0 };
}
function collideMem() {
  const P = W.pos, m = W.memorial, c = m?.roomPos; if (!P || !c) return;
  let x = P.x, z = P.y;
  const dx = x - c.x, dz = z - c.z, d = Math.hypot(dx, dz);
  const maxR = MEM_ROOM_R - 0.55;
  if (d > maxR) {
    const k = maxR / (d || 1);
    x = c.x + dx * k; z = c.z + dz * k;
  }
  const st = W.player?.style;
  if (st?.mode !== 'float') {
    for (const col of m.cols || []) {
      if (col.z < (m.exit?.z || 0) - 80) continue;
      const ex = x - col.x, ez = z - col.z, ed = Math.hypot(ex, ez), min = (col.r || 0.38) + 0.28;
      if (ed < min && ed > 1e-4) { x = col.x + ex / ed * min; z = col.z + ez / ed * min; }
    }
  }
  P.x = x; P.y = z;
  if (W.player) W.player.a.inWater = false;
}
function memDoorVolume(px, pz, ox, oz, acrossW, throughW) {
  return Math.abs(px - ox) < acrossW && Math.abs(pz - oz) < throughW;
}
function tickMemDoors() {
  if (!W.memorial || W.memBusy || W.intro || W.tour || W.mode === 'form' || W.camHold || W.travel) return;
  if (memFadeElOn()) return;
  if (W.memDoorCool && W.t < W.memDoorCool) return;
  if (W.memInside) {
    const e = W.memorial.exit;
    if (e && memDoorVolume(W.pos.x, W.pos.y, e.x, e.z, 1.15, 0.72)) exitMemorial();
  } else {
    const d = W.memorial.door;
    if (d && memDoorVolume(W.pos.x, W.pos.y, d.x, d.z, 1.15, 0.72)) {
      if (isSeed() && burrowing()) {
        if (!W._memBurrowHint || W.t - W._memBurrowHint > 3.2) {
          W._memBurrowHint = W.t;
          toast('Surface to enter the memorial');
        }
        return;
      }
      enterMemorial();
    }
  }
}
function tickMemorial(dt) {
  const m = W?.memorial;
  if (!memorialWanted()) { if (m) disposeMemorial(); return; }
  if (!m) { ensureMemorial(); return; }
  maybeEnterMemorialQuery();
  if (m.doorGlow) {
    const k = 0.32 + (W.motion ? Math.sin(W.t * 0.55) * 0.06 : 0);
    if (Math.abs(k - (m._glowK || -1)) > 0.01) { m.doorGlow.material.opacity = k; if (m.exitGlow) m.exitGlow.material.opacity = k + 0.04; m._glowK = k; }
  }
  if (m.frameG && W.camera && W.memInside) {
    const dx = W.camera.position.x - (m.roomPos.x);
    const dz = W.camera.position.z - (m.roomPos.z);
    m.frameG.rotation.y = Math.atan2(dx, dz);
  }
  if (W.memInside) tickMemSpirits(dt);
  tickMemDoors();
  if ((W.t - (m._uiT || 0)) > 0.18) { m._uiT = W.t; memNearUI(); }
}
function syncMemLegend() {
  const el = $('.wd-mem-leg', W?.root);
  if (el) el.hidden = !(memorialWanted() && W.memorial);
}
function memNearUI() {
  const b = $('.wd-mem-btn', W?.root); if (!b || !W?.root) return;
  const open = $('.wd-mem', W.root) && !$('.wd-mem', W.root).hidden;
  const leave = $('[data-mem="leave"]', b);
  const read = $('[data-mem="open"]', b);
  let show = false, showLeave = false, showRead = false;
  if (W.memInside && W.memorial) {
    const c = W.memorial.roomPos, d = Math.hypot(W.pos.x - c.x, W.pos.y - c.z);
    showRead = !open && d < 6.5;
    showLeave = !open;
    show = showRead || showLeave;
  } else if (!open && W.memorial?.door) {
    const d = Math.hypot(W.pos.x - W.memorial.door.x, W.pos.y - W.memorial.door.z);
    showRead = false;
    show = false;
    if (d < 4.2) show = false;
  }
  if (leave) leave.hidden = !showLeave;
  if (read) read.hidden = !showRead;
  b.hidden = !show || open;
}

function memPathCrossesDoor(x0, z0, x1, z1) {
  const d = W.memorial?.door; if (!d) return false;
  if ((z0 - d.z) * (z1 - d.z) > 0) return false;
  const t = (d.z - z0) / ((z1 - z0) || 1e-9);
  if (t < 0 || t > 1) return false;
  const x = x0 + (x1 - x0) * t;
  return Math.abs(x - d.x) < 1.7;
}
function ensurePlayerVisible(forceSnap) {
  const pl = W.player;
  if (!pl?.root || !W.camera || W.mode === 'form') return false;
  pl.root.visible = true;
  if (pl.mesh) pl.mesh.visible = true;
  if (pl.sh && !burrowing()) pl.sh.visible = true;
  if (pl.youRing && !burrowing()) pl.youRing.visible = true;
  try { remakePlayerIfNeeded(); } catch {}
  if (W.camHold || W.intro || W.tour || W.memBusy || W.travel || W.overOn || W.photo) return true;
  let onScreen = true;
  try {
    const y0 = (pl.body?.position.y || 0);
    const mid = new THREE.Vector3(W.pos.x, y0 + (pl.h || 1) * 0.45, W.pos.y);
    mid.project(W.camera);
    onScreen = mid.z < 1 && mid.x > -1.12 && mid.x < 1.12 && mid.y > -1.12 && mid.y < 1.12;
  } catch {}
  if ((forceSnap || !onScreen) && !burrowing()) {
    W.camHold = null;
    try { snapCam(); } catch {}
  }
  return true;
}
function goMemorial() {
  if (!W) return;
  if (W.memInside && W.memorial?.roomPos) {
    const c = W.memorial.roomPos;
    W.yaw = Math.atan2(W.pos.x - c.x, W.pos.y - c.z);
    findMenu(false);
    return;
  }
  if (!W.memorial && memorialWanted()) ensureMemorial();
  const m = W.memorial, d = m?.door; if (!d) return;
  closeCard(); closeMemorialCard(); findMenu(false); closeSheet(); closePops();
  if (W.intro) finishIntro(true);
  if (W.tour) finishTour(true);
  setCine(false);
  W.camHold = null;
  W.memDoorCool = (W.t || 0) + 2.4;
  const px = d.x, pz = d.z + 2.55, yaw = 0;
  const pitch = 0.42, dist = W.size.w < W.size.h ? 9.5 : 8.2;
  const finish = () => {
    W.sit = null; W.idle = 0; W.flyIn = 0; W.travel = null; W.vel.set(0, 0);
    W.pos.set(px, pz); W.yaw = yaw; W.pitch = pitch; W.dist = clampZoom(dist);
    W.memView = false;
    W.memDoorCool = (W.t || 0) + 0.35; // Find parks you outside the door volume, so the door can arm quickly
    if (W.player?.style?.mode === 'float') { W.depth = 0; W.hover = Math.min(Math.max(W.hover || 0, 1.2), 3.2); W.flyBias = 0; }
    else { W.depth = 0; if (!isSeed()) W.hover = 0; }
    try { collide(); snapCam(); applyUnderLook(); updatePlot(); memNearUI(); ensurePlayerVisible(true); } catch {}
  };
  const startTravel = (x, z, done) => {
    const span = Math.hypot(x - W.pos.x, z - W.pos.y);
    const instant = !W.motion || span < 4;
    W.sit = null; W.idle = 0; W.vel.set(0, 0);
    if (instant) { W.pos.set(x, z); done(); return; }
    W.travel = {
      t: 0, dur: clamp(0.55 + span * 0.01, 0.7, 1.3),
      from: { x: W.pos.x, z: W.pos.y, yaw: W.yaw, pitch: W.pitch, dist: W.distCur ?? W.dist },
      to: { x, z, yaw, pitch, dist, finish: done },
    };
  };
  // A straight line from north of the pond to the front of the door crosses the
  // gateway and used to trigger the room mid-flight, leaving the camera at the
  // gate while the player was already inside.
  if (memPathCrossesDoor(W.pos.x, W.pos.y, px, pz)) {
    const side = (W.pos.x >= d.x) ? 1 : -1;
    const vx = d.x + side * 5.6, vz = d.z + 2.55;
    startTravel(vx, vz, () => startTravel(px, pz, finish));
    return;
  }
  startTravel(px, pz, finish);
}
function openMemorialCard() {
  const el = $('.wd-mem', W.root); if (!el) return;
  el.hidden = false;
  memNearUI();
}
function closeMemorialCard() {
  const el = $('.wd-mem', W.root); if (el) el.hidden = true;
  memNearUI();
}
function pickMemorial(cx, cy) {
  const m = W?.memorial; if (!m || W.mode === 'form' || burrowing()) return false;
  if (W.memInside && m.frameG) {
    V.set(m.roomPos.x, 3.35, m.roomPos.z).project(W.camera);
    if (V.z < 1 && V.z > -1) {
      const d = Math.hypot((V.x + 1) / 2 * W.size.w - cx, (1 - V.y) / 2 * W.size.h - cy);
      if (d < 80) { openMemorialCard(); return true; }
    }
    return false;
  }
  if (m.door) {
    V.set(m.door.x, 2.2, m.door.z).project(W.camera);
    if (V.z < 1 && V.z > -1) {
      const d = Math.hypot((V.x + 1) / 2 * W.size.w - cx, (1 - V.y) / 2 * W.size.h - cy);
      if (d < 56 && Math.hypot(W.pos.x - m.door.x, W.pos.y - m.door.z) < 14) {
        toast('Walk through the doorway to enter the memorial');
        return true;
      }
    }
  }
  return false;
}
function updateMemLabels() {
  const box = $('.wd-labels', W.root); if (!box) return;
  if (!W.memorial?.orbits || W.mode === 'form') { box.innerHTML = ''; W.lab = []; W.labKey = 'mem-empty'; return; }
  const cand = [];
  for (const o of W.memorial.orbits) {
    const d = Math.hypot(o.x - W.pos.x, o.z - W.pos.y);
    if (d < 3.8 && o.id !== W.pid) cand.push([d, o]);
  }
  cand.sort((a, b) => a[0] - b[0]);
  const show = cand.slice(0, 3).map(([, o]) => ({ id: o.id, x: o.x, z: o.z, hover: o.hy, h: o.h || 0.8, bob: 0, ph: 0, seg: 'reveal', mem: true }));
  if (W.pid && W.player?.p) {
    const ph = W.player.h || 1, py = (W.player.body?.position.y || 0) - (W.player.pivotC ? ph / 2 : 0);
    show.unshift({ id: W.pid, x: W.pos.x, z: W.pos.y, hover: py, h: ph, bob: 0, ph: 0, seg: W.player.p.seg, you: true });
  }
  const key = show.map((c) => c.id + (c.you ? 'Y' : 'M')).join(',') + '|mem';
  if (key !== W.labKey) {
    W.labKey = key; box.innerHTML = '';
    W.lab = show.map((c) => {
      const b = document.createElement('button');
      b.className = 'wd-lab s-' + c.seg + (c.you ? ' you' : '');
      b.dataset.id = c.id; b.type = 'button';
      if (c.you) b.classList.add('you');
      if (c.mem) b.dataset.memlab = '1';
      const p = W.app.byId().get(c.id);
      b.textContent = c.you ? ('You · ' + labelText(p)) : ('#' + c.id + ' · Spirit');
      box.appendChild(b);
      return { el: b, c };
    });
  }
  const { pad, boxes, w: sw, h: sh } = labelSafe();
  for (const item of W.lab || []) {
    const { el, c } = item;
    if (c.you && W.player) {
      c.x = W.pos.x; c.z = W.pos.y; c.h = (W.player.h || 1);
      c.hover = (W.player.body?.position.y || 0) - (W.player.pivotC ? c.h / 2 : 0);
    } else if (c.mem) {
      const o = W.memorial.orbits.find((x) => x.id === c.id);
      if (o) { c.x = o.x; c.z = o.z; c.hover = o.hy; c.h = o.h || 0.8; }
    }
    const wy = c.hover + c.h + 0.35;
    V.set(c.x, wy, c.z); V.applyMatrix4(W.camera.matrixWorldInverse);
    if (V.z > -0.2) { el.style.display = 'none'; continue; }
    V.set(c.x, wy, c.z).project(W.camera);
    if (V.z < -1 || V.z > 1) { el.style.display = 'none'; continue; }
    const ax = (V.x + 1) / 2 * sw, ay = (1 - V.y) / 2 * sh;
    if (ax < -36 || ax > sw + 36 || ay < -36 || ay > sh + 36) { el.style.display = 'none'; continue; }
    el.style.display = ''; el.style.maxWidth = Math.max(48, pad.r - pad.l) + 'px';
    const lw = Math.min(el.offsetWidth || 80, Math.max(48, pad.r - pad.l)), lh = el.offsetHeight || 24;
    const p = placeLab(ax, ay, lw, lh, pad, boxes);
    if (!p) { el.style.display = 'none'; continue; }
    el.style.transform = 'translate(' + p.x.toFixed(1) + 'px,' + p.y.toFixed(1) + 'px)';
    const edge = ax < 0 || ax > sw || ay < 0 || ay > sh, fade = p.tight || p.d > 100 || edge;
    el.style.opacity = fade ? '0.62' : '1';
    el.style.pointerEvents = (c.mem || (fade && (p.d > 130 || edge))) ? 'none' : '';
    boxes.push({ l: p.x - 4, t: p.y - 4, r: p.x + lw + 4, b: p.y + lh + 4 });
  }
}
function paintMemMap(g) {
  const c = W.memorial?.roomPos; if (!c || !g) return;
  g.fillStyle = '#1c1814'; g.fillRect(0, 0, 160, 160);
  const [cx, cz] = toMap(c.x, c.z);
  const [rx] = toMap(c.x + MEM_ROOM_R, c.z);
  const rad = Math.abs(rx - cx);
  g.fillStyle = '#3a332b'; g.beginPath(); g.arc(cx, cz, rad, 0, 7); g.fill();
  g.strokeStyle = '#c4a46a'; g.lineWidth = 1.6; g.beginPath(); g.arc(cx, cz, rad, 0, 7); g.stroke();
  const [px, pz] = toMap(c.x, c.z);
  g.fillStyle = '#d8c08a'; g.beginPath(); g.arc(px, pz, 3.2, 0, 7); g.fill();
  if (W.memorial.exit) {
    const [ex, ez] = toMap(W.memorial.exit.x, W.memorial.exit.z);
    g.strokeStyle = '#e8d8b0'; g.lineWidth = 1.4; g.strokeRect(ex - 4, ez - 2, 8, 4);
  }
}


function collide() {
  const pl = W.player; if (!pl) return; const st = pl.style, B = W.L.bounds, P = W.pos, pr = 0.35, L = W.L;
  if (W.memInside) { collideMem(); return; }
  P.x = clamp(P.x, B.minX - 4, B.maxX + 4); P.y = clamp(P.y, B.minZ - 4, B.maxZ + 4);
  if (W.memorial?.door && st.mode !== 'float') {
    for (const col of W.memorial.doorCols || []) {
      const ex = P.x - col.x, ez = P.y - col.z, ed = Math.hypot(ex, ez), min = (col.r || 0.38) + 0.28;
      if (ed < min && ed > 1e-4) { P.x = col.x + ex / ed * min; P.y = col.z + ez / ed * min; }
    }
  }
  const dx = P.x - L.pond.x, dz = P.y - L.pond.z, dp = Math.hypot(dx, dz);
  pl.a.inWater = dp < POND_R - 0.3;
  if (st.mode === 'float') return; // spirits drift over everything
  const dug = burrowing();
  if (dug && dp < POND_R + 2.4) { W.depth = Math.min(W.depth || 0, Math.max(0, dp - POND_R - 1.05)); if (dp < POND_R + 1.15) W.depth = 0; }
  if (dug || !st.water) {
    const keep = dug ? POND_R + 1.2 : POND_R + pr;
    if (dp < keep && !(st.water && !dug)) {
      const nx = dp > 1e-4 ? dx / dp : 1, nz = dp > 1e-4 ? dz / dp : 0;
      P.x = L.pond.x + nx * keep; P.y = L.pond.z + nz * keep; pl.a.inWater = false;
    }
  }
  if (dug) return; // seeds slip under trees, signs and plants
  for (let it = 0; it < 3; it++) near(P.x, P.y, (c) => { if (c.pocket && (!c.solid || c.id === W.pid)) return; if (W.sit && c.bench) return; const ex = P.x - c.x, ez = P.y - c.z, d = Math.hypot(ex, ez), m = c.r + pr; if (d < m && d > 1e-4) { P.x = c.x + ex / d * m; P.y = c.z + ez / d * m; } });
}
function emit(x, y, z, col, n = 1, spread = 0.3, up = 0.6) {
  if (!W.motion || !W.pl) return;
  for (let i = 0; i < n; i++) {
    W.pi = (W.pi + 1) % W.pl.length; const p = W.pl[W.pi];
    p.life = 1; p.x = x + (Math.random() - 0.5) * spread; p.y = y + (Math.random() - 0.5) * spread; p.z = z + (Math.random() - 0.5) * spread;
    p.vx = (Math.random() - 0.5) * 0.6; p.vy = up * (0.5 + Math.random()); p.vz = (Math.random() - 0.5) * 0.6;
    if (!p.c) p.c = new THREE.Color(); p.c.set(col);
  }
}
function emitDirt(x, y, z, col, n = 1, spread = 0.3, up = 0.6, life = 1) {
  if (!W.dl) return;
  const nn = W.motion ? n : Math.min(n, 5); if (!nn) return;
  const c = new THREE.Color(col);
  for (let i = 0; i < nn; i++) {
    W.di = (W.di + 1) % W.dl.length; const p = W.dl[W.di];
    p.life = W.motion ? life : Math.min(life, 0.6);
    p.x = x + (Math.random() - 0.5) * spread; p.y = y + (Math.random() - 0.5) * spread * 0.5; p.z = z + (Math.random() - 0.5) * spread;
    p.vx = (Math.random() - 0.5) * 1.3; p.vy = up * (0.45 + Math.random()); p.vz = (Math.random() - 0.5) * 1.3; p.c = c;
  }
}
function burstDirt(x, y, z, pop) {
  const g = y, heavy = !W.lowFx && W.motion;
  emitDirt(x, g, z, pop ? 0xd8b48a : 0xb5895c, heavy ? (pop ? 44 : 30) : 10, pop ? 1.35 : 0.95, pop ? 2.3 : 1.4, pop ? 1.55 : 1.2);
  emitDirt(x, g + 0.15, z, 0x8a5a36, heavy ? 10 : 3, 0.55, pop ? 1.2 : 0.7, 1.0);
  if (W.burst) {
    W.burst.visible = true; W.burst.position.set(x, g + 0.05, z); W.burst.scale.setScalar(0.45);
    W.burst.material.opacity = 0.95; W.burstT = W.t; W.burstLife = W.motion ? (pop ? 1.05 : 0.75) : 0.35;
  }
  if (!coarse()) W.shake = W.motion ? (pop ? 0.14 : 0.08) : 0.02;
  AMB.thud(); if (pop && W.motion) setTimeout(() => { if (W && AMB.on) AMB.thud(); }, 90);
}
const TMP = new THREE.Object3D();

function publishWorldStats() {
  if (!W?.renderer) return;
  const info = W.renderer.info.render;
  const G = W.grid;
  let plotHere = null;
  if (G && W.L) {
    const gx = Math.round(W.pos.x) - G.x0, gz = Math.round(W.pos.y) - G.z0;
    const v = gx >= 0 && gz >= 0 && gx < G.w && gz < G.h ? G.a[gz * G.w + gx] : 0;
    plotHere = v > 0 ? W.L.plots[v - 1] : null;
  }
  const q2208 = W.L?.pos.get(2208);
  window.__world = { fps: W.fps, fpsSmooth: W.fpsSmooth == null ? W.fps : +W.fpsSmooth.toFixed(1), jsMs: +(W.jsMs || 0).toFixed(2), readyAt: W.readyAt ? +W.readyAt.toFixed(0) : null, calls: info.calls, tris: info.triangles, geos: W.renderer.info.memory.geometries, texs: W.renderer.info.memory.textures, sit: !!W.sit, photoBusy: !!W.photoBusy, pr: W.pr, lowFx: !!W.lowFx, quality: W.quality || 'auto', pockets: W.pk?.size || 0, mode: W.mode, pid: W.pid, style: W.player?.style?.label || null, float: W.player?.style?.mode === 'float', seed: isSeed(), under: burrowing(), depth: +(W.depth || 0).toFixed(2), hover: +W.hover.toFixed(2), flyBias: +(W.flyBias || 0).toFixed(2), flyHold: W.flyHold || 0, burrowArmed: !!W.burrowArmed, keys: [...W.keys], inWater: !!W.player?.a?.inWater, ground: +heightAt(W.pos.x, W.pos.y).toFixed(2), clearance: W.player?.style?.mode === 'float' ? +clearanceAt(W.pos.x, W.pos.y, 0).toFixed(2) : 0, pos: { x: +W.pos.x.toFixed(2), z: +W.pos.y.toFixed(2) }, y: +(burrowing() ? heightAt(W.pos.x, W.pos.y) - W.depth : W.player?.style?.mode === 'float' ? W.hover : 0).toFixed(2), plotOwner: plotHere?.owner || null, plotN: plotHere?.n || 0, plotChip: ($('.wd-plot span', W.root)?.textContent || ''), p2208: q2208 ? { owner: q2208.plot.owner, n: q2208.plot.n, inPlot: q2208.plot.ids.includes(2208) } : null, wx: W.wx, walked: Math.round(W.walked || 0), visited: W.visited?.size || 0, bumps: W.bumps?.length || 0, ribbon: W.ribbonPts?.length || 0, idle: +((W.idle || 0).toFixed(2)), yaw: +W.yaw.toFixed(3), pitch: +W.pitch.toFixed(3), dist: +W.dist.toFixed(2), travel: !!W.travel, night: !!W.night, skyDay: +(W.skyDay ?? 1).toFixed(3), skyDusk: +(W.skyDusk || 0).toFixed(3), season: seasonOf().name, overOn: !!W.overOn };
}
function tickAutoQuality() {
  if ((W.quality || 'auto') !== 'auto' || W._pretty || !W.renderer) return;
  const fps = W.fpsSmooth == null ? W.fps : W.fpsSmooth;
  const now = performance.now();
  if (fps < 34) W._lowHold = (W._lowHold || 0) + 1;
  else if (fps > 44) W._lowHold = Math.max(0, (W._lowHold || 0) - 1);
  if (!W.lowFx && (W._lowHold || 0) >= 2) W.lowFx = true;
  if (W.lowFx && (W._lowHold || 0) === 0 && fps > 50) W.lowFx = false;
  if (W._prUntil && now < W._prUntil) return;
  const phone = !!(W.size && W.size.w < W.size.h) || coarse();
  const dropAt = phone ? 42 : 40, upAt = phone ? 58 : 56;
  if (fps < dropAt && W.pr > 1) {
    W.pr = Math.max(1, +(W.pr - (phone ? 0.18 : 0.15)).toFixed(2));
    try { W.renderer.setPixelRatio(W.pr); resize(); } catch {}
    W._prUntil = now + (phone ? 5000 : 4000);
  } else if (fps >= upAt && !W.lowFx && W.pr < W.maxPR) {
    W.pr = Math.min(W.maxPR, +(W.pr + 0.1).toFixed(2));
    try { W.renderer.setPixelRatio(W.pr); resize(); } catch {}
    W._prUntil = now + (phone ? 8000 : 6000);
  }
}
function installDebugHooks() {
  if (!W || W._hooks) return; W._hooks = true;
            window.__worldGo = (x, z) => { if (!W || W.failed) return; W.travel = null; W.sit = null; W.idle = 0; W.pos.set(x, z); W.vel.set(0, 0); collide(); if (W.player?.style?.mode === 'float') { W.depth = 0; W.hover = clearanceAt(W.pos.x, W.pos.y, 0); } else if (isSeed()) { W.hover = 0; if (burrowing() && pondDist() < POND_R + 0.8) W.depth = 0; } else { W.depth = 0; W.hover = 0; } snapCam(); applyUnderLook(); updatePlot(); };
      window.__worldDig = (d) => { if (!isSeed()) return; W.depth = clamp(d == null ? BURROW_MAX : d, 0, BURROW_MAX); if (W.depth <= 0.05) { W.depth = 0; W.burrowArmed = false; W.keys.delete('c'); W.keys.delete('z'); if ((W.flyHold || 0) < 0) W.flyHold = 0; } else W.burrowArmed = true; collide(); applyUnderLook(); snapCam(); refreshYou(); return { depth: W.depth, under: burrowing() }; };
      window.__worldSky = (mode) => { if (!W || W.failed) return; W.skyMode = mode === 'night' || mode === 'day' || mode === 'auto' ? mode : 'auto'; updateSky(true); return { sky: W.skyMode, night: W.night }; };
      window.__worldCam = (yaw, pitch, dist) => { if (!W) return; if (yaw!=null) W.yaw = yaw; if (pitch!=null) W.pitch = pitch; if (dist!=null) W.dist = clampZoom(dist); snapCam(); };
      window.__worldPretty = () => { if (!W) return; W._pretty = true; W.lowFx = false; };
      window.__worldQuality = (q) => { if (!W) return; applyQuality(q || 'auto'); return W.quality; };
      window.__worldSheet = (on) => { if (on === false) closeSheet(); else openSheet(); return !$('.wd-sheet', W.root)?.hidden; };
      window.__worldHour = (h) => { if (!W) return null; if (h !== undefined) { W.hourOverride = (h === false || h === null) ? null : Number(h); updateSky(true); } return { hour: skyHour(), day: W.skyDay, dusk: W.skyDusk, night: !!W.night }; };
      window.__worldSeason = (s) => { if (!W) return null; if (s !== undefined) { W.seasonOverride = (s === 'winter' || s === 'spring' || s === 'summer' || s === 'autumn') ? s : null; updateSky(true); } return seasonOf(); };
      window.__worldPhoto = () => photo();
      window.__worldMp = () => ({ wanted: mpWanted(), pref: mpPref(), url: mpUrl(), ...(W?.mp?.debug?.() || { status: !mpUrl() && mpWanted() ? 'off' : (W?.mp ? W.mp.status?.() : 'off'), peers: [], socketsOpened: 0, socketsClosed: 0, readyState: -1 }) });
      window.__worldSetMp = (on) => { if (!MP_ENABLED) return window.__worldMp?.() || { status: 'off', readyState: -1 }; setMpPref(!!on); return window.__worldMp(); };
      window.__worldPlace = (x, z, yaw) => { if (!W || W.mode === 'form') return null; W.travel = null; W.sit = null; W.pos.set(+x, +z); W.vel.set(0, 0); W.idle = 0; if (yaw != null && Number.isFinite(+yaw)) W.yaw = +yaw; try { snapCam(); } catch {} return { x: +W.pos.x.toFixed(2), z: +W.pos.y.toFixed(2), yaw: +W.yaw.toFixed(3) }; };
      window.__worldHold = (keys) => { if (!W) return []; W.keys.clear(); for (const k of (keys || [])) W.keys.add(String(k).toLowerCase()); return [...W.keys]; };
      window.__worldPos = () => ({ x: +W.pos.x, z: +W.pos.y, vel: +Math.hypot(W.vel.x, W.vel.y), sit: !!W.sit, travel: !!W.travel, intro: !!W.intro, cine: !!W.cine, keys: [...W.keys], hover: +(W.hover || 0) });
      window.__worldSkyZone = () => ({ hour: skyHour() });
      window.__worldMemorial = () => {
        const m = W?.memorial, d = m?.door, c = m?.roomPos;
        const info = W.renderer?.info?.render;
        return {
          wanted: memorialWanted(), on: !!m, inside: !!W.memInside, busy: !!W.memBusy,
          x: d ? +d.x.toFixed(2) : null, y: m ? 1.7 : null, z: d ? +d.z.toFixed(2) : null,
          door: d ? { x: +d.x.toFixed(2), z: +d.z.toFixed(2) } : null,
          room: c ? { x: +c.x.toFixed(2), z: +c.z.toFixed(2) } : null,
          exit: m?.exit ? { x: +m.exit.x.toFixed(2), z: +m.exit.z.toFixed(2) } : null,
          spirits: m?.spiritN || 0, spiritSig: m?.spiritSig || '',
          loaded: !!m?.loaded, fallback: !!m?.fallback,
          visible: W.memInside ? m?.room?.visible !== false : m?.doorRoot?.visible !== false,
          jsMs: +(W.jsMs || 0).toFixed(2), calls: info?.calls ?? null, tris: info?.triangles ?? null,
          fps: W.fps, fade: !!$('.wd-mem-fade.on', W.root),
        };
      };
      window.__worldGoMemorial = () => { goMemorial(); return window.__worldMemorial?.(); };
      window.__worldEnterMemorial = (instant) => { enterMemorial({ instant: instant !== false }); return window.__worldMemorial?.(); };
      window.__worldExitMemorial = (instant) => { exitMemorial({ instant: instant !== false, force: true }); return window.__worldMemorial?.(); };
      window.__worldCamHold = (on, px, py, pz, lx, ly, lz) => {
        if (!W) return null;
        if (!on) { W.camHold = null; try { snapCam(); } catch {} return { hold: false }; }
        W.camHold = { px: +px, py: +py, pz: +pz, lx: +lx, ly: +ly, lz: +lz };
        W.camera.position.set(+px, +py, +pz); W.camera.lookAt(+lx, +ly, +lz);
        return { hold: true };
      };
      window.__worldYouVisible = () => {
        const pl = W.player; if (!pl?.mesh || !W.camera) return { ok: false, reason: 'no-player' };
        const y0 = (pl.body?.position.y || 0);
        const mid = new THREE.Vector3(W.pos.x, y0 + (pl.h || 1) * 0.45, W.pos.y);
        mid.project(W.camera);
        const top = new THREE.Vector3(W.pos.x, y0 + (pl.h || 1) * 0.85, W.pos.y);
        const bot = new THREE.Vector3(W.pos.x, y0 + 0.05, W.pos.y);
        top.project(W.camera); bot.project(W.camera);
        const ndcH = Math.abs(top.y - bot.y);
        const inFront = Number.isFinite(mid.z) && mid.z < 1.25 && mid.z > -1.25;
        const midIn = mid.x > -1.35 && mid.x < 1.35 && mid.y > -1.4 && mid.y < 1.4;
        const botIn = bot.z < 1.25 && bot.x > -1.35 && bot.x < 1.35 && bot.y > -1.5 && bot.y < 1.5;
        const onScreen = (inFront || botIn || ndcH > 0.12) && (midIn || botIn || ndcH > 0.12);
        const prox = pl.mesh.material?.userData?.uProx?.value ?? 1;
        const tag = !!document.querySelector('.wd-lab.you');
        const dug = typeof burrowing === 'function' && burrowing();
        const ok = !!pl.p && pl.root.visible !== false && pl.mesh.visible !== false && prox >= 0.99 && (dug || tag || (onScreen && ndcH > 0.03) || ndcH > 0.12);
        return { ok, pid: W.pid, prox, onScreen, ndcH, tag, ring: !!pl.youRing?.visible, dug, h: pl.h, mode: W.mode };
      };
      window.__worldGroundAudit = () => {
        const hideId = W.common?.uHide?.value ?? W.pid ?? -1;
        const under = W.common?.uUnder?.value > 0.5;
        const inv = W.camera.matrixWorldInverse;
        const v = new THREE.Vector3();
        const fadeOf = (x, hover, pad, h) => {
          v.set(x, hover, 0);
          // z is world z — W.pos uses y for z, mounds sit at world z
        };
        const stray = [];
        const n = W.mound?.count || 0;
        for (let i = 0; i < n; i++) {
          const id = W.moId ? W.moId[i] : W.moundIds?.[i];
          if (id == null || id === hideId) continue;
          const pad = W.moPad ? W.moPad[i] : Math.max(W.pk.get(id)?.h || 0.8, 0.5) * 0.55;
          const h = W.moH ? W.moH[i] : (W.pk.get(id)?.h || 0.8);
          const q = W.L?.pos.get(id); if (!q) continue;
          v.set(q.x, 0.1, q.z).applyMatrix4(inv);
          const vFog = -v.z - pad;
          const near0 = under ? 0.25 : (1.35 + h * 0.3);
          const near1 = under ? 1.15 : (2.7 + h * 0.55);
          let fade = Math.min(1, Math.max(0, (vFog - near0) / Math.max(near1 - near0, 1e-4)));
          fade = fade * fade * (3 - 2 * fade); // smoothstep
          fade *= fade;
          if (fade >= 0.08) {
            // owner sprite should also be visible; if the sprite would be discarded, this mound is a stray
            const sp = W.pk.get(id);
            const spad = sp ? Math.max(sp.h || 0, 0.5) * 0.55 : pad;
            const sh = sp?.h || h;
            v.set(q.x, sp?.hover || 0.1, q.z).applyMatrix4(inv);
            const sFog = -v.z - spad;
            const s0 = under ? 0.25 : (1.35 + sh * 0.3);
            const s1 = under ? 1.15 : (2.7 + sh * 0.55);
            let sf = Math.min(1, Math.max(0, (sFog - s0) / Math.max(s1 - s0, 1e-4)));
            sf = sf * sf * (3 - 2 * sf); sf *= sf;
            if (sf < 0.08) stray.push({ id, typ: 'mound', fade, sprite: sf });
          }
        }
        return { strayN: stray.length, stray: stray.slice(0, 20), mounds: n, hideId };
      };
      window.__worldIntro = (on) => { try { if (on === false) { localStorage.setItem('world:intro', '1'); finishIntro(true); return false; } localStorage.removeItem('world:intro'); } catch {} startIntro(); return !!W.intro; };
      window.__worldTour = (on) => { if (on === false) { finishTour(true); return false; } startTour(); return !!W.tour; };
      window.__worldCine = (on) => { setCine(on !== false); return !!W.cine; };
      window.__worldRarity = (on) => { setRarity(on !== false); return !!W.rarity; };
      window.__worldPoster = (on) => { if (on != null) setPosterOn(!!on); return posterOn(); };
      window.__worldPosterSize = (v) => { if (v) setPosterSize(v); return posterSize(); };
      window.__worldOverview = (on) => { if (on === false) { closeOverview(); return false; } openOverview(); return !!W.overOn; };
      window.__worldThirst = () => thirstyList();
      window.__worldActivity = (msg, id) => { if (msg) pushActivity(String(msg), id || 0); return (W.pulses || []).map((p) => p.id); };
      window.__worldShareView = () => viewQuery();
      window.__worldWx = (m) => { if (!W) return null; setWeather(m === 'rain' ? 'rain' : 'clear'); return W.wx; };
      window.__worldSit = () => { if (!W) return null; sitToggle(); return { sit: !!W.sit, x: W.pos.x, z: W.pos.y }; };
      window.__worldBench = () => { const b = W.benches?.[0]; if (!b) return null; W.sit = null; W.pos.set(b.x + 0.2, b.z + 0.2); W.vel.set(0, 0); collide(); snapCam(); sitUI(); return { x: W.pos.x, z: W.pos.y, near: !!nearBench() }; };
      window.__worldJump = (k) => { if (k === 'thirsty') jumpThirsty(); else jumpKind(k); return { hi: W.hi, pid: W.pid }; };
      window.__worldWalk = () => ({ m: W.walked || 0, plots: W.visited?.size || 0 });
      window.__worldStuck = () => { if (!isSeed()) return null; W.depth = 0; W.burrowArmed = false; W.keys.add('c'); W.flyHold = 0; applyUnderLook(); snapCam(); return { depth: W.depth, armed: W.burrowArmed }; };
      window.__worldFindWilt = () => { const now=Date.now(), by=W.app.byId(); for (const p of by.values()) { if (p.seg!=='plant') continue; const st = stateOf(p, now); if (st.k==='wilting' || st.k==='withered') { const q=W.L.pos.get(p.i); return { id:p.i, k:st.k, left:st.left, kind:p.kind, x:q?.x, z:q?.z }; } } return null; };
      window.__worldSpheres = () => {
        if (!W?.scene) return [];
        const out = [];
        W.scene.traverse((o) => {
          const g = o.geometry; if (!g) return;
          const typ = g.type || '';
          if (!/Sphere/.test(typ)) return;
          const r = g.parameters?.radius;
          const p = new THREE.Vector3();
          try { o.getWorldPosition(p); } catch { p.set(0, 0, 0); }
          const col = o.material?.color;
          out.push({ type: typ, r, count: o.isInstancedMesh ? o.count : 1, visible: !!o.visible, x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), hex: col ? '#' + col.getHexString() : null });
        });
        return out;
      };
      window.__worldLook = (pitch, dist, yaw) => { if (!W) return null; if (pitch != null) W.pitch = clamp(+pitch, 0.16, 1.25); if (dist != null) W.dist = clampZoom(+dist); if (yaw != null) W.yaw = +yaw; try { snapCam(); } catch {} return { pitch: W.pitch, dist: W.dist, yaw: W.yaw }; };
      window.__worldHideTrees = (on) => { if (W.pineTrees) W.pineTrees.visible = !on; if (W.roundTrees) W.roundTrees.visible = !on; return { pines: W.pineTrees?.count, rounds: W.roundTrees?.count, hidden: !!(on) }; };
      window.__worldPick = (seg, n = 8) => {
        const by = W.app?.byId?.(); if (!by) return [];
        const out = [];
        for (const p of by.values()) {
          if (seg && p.seg !== seg) continue;
          const q = W.L?.pos.get(p.i); if (!q) continue;
          const st = stateOf(p);
          const hit = atlasHit(p);
          out.push({ id: p.i, seg: p.seg, k: st.k, kind: p.kind || null, x: +q.x.toFixed(2), z: +q.z.toFixed(2), art: hit?.seg || null, fallback: !!(hit && hit.seg !== p.seg), left: st.left });
          if (out.length >= n) break;
        }
        return out;
      };
      window.__worldPlots = () => (W.L?.plots || []).map((p) => ({ x: p.x, z: p.z, w: p.w, d: p.d, n: p.n, owner: p.owner, ids: p.ids.slice(0, 4) }));
      window.__worldStages = () => {
        const by = W.app?.byId?.(); if (!by) return [];
        const now = Date.now(), seen = new Map();
        for (const p of by.values()) {
          const q = W.L?.pos.get(p.i); if (!q) continue;
          const st = stateOf(p, now);
          const key = [p.seg, p.kind || '', st.k, st.left != null && st.left <= 0 ? 'zero' : (st.left != null && st.left < 3600 ? 'soon' : 'ok')].join('|');
          if (seen.has(key)) continue;
          seen.set(key, { id: p.i, seg: p.seg, kind: p.kind || null, k: st.k, left: st.left, x: +q.x.toFixed(2), z: +q.z.toFixed(2) });
        }
        return [...seen.values()];
      };
      window.__worldTeleport = (id, instant) => { teleport(+id, { instant: instant !== false }); return { id: +id, travel: !!W.travel }; };
      window.__worldHidePockets = (on) => {
        W._hidePk = !!on;
        for (const s of ['seed', 'plant', 'reveal']) {
          const m = W.meshes?.[s]; if (!m) continue;
          if (on) { m.visible = false; if (m.parent) m.parent.remove(m); }
          else { m.visible = (m.geometry?.instanceCount || 0) > 0; if (!m.parent && W.scene) W.scene.add(m); }
        }
        return ['seed','plant','reveal'].map((s) => ({ s, vis: W.meshes?.[s]?.visible, parent: !!W.meshes?.[s]?.parent }));
      };
      window.__worldHidePlayer = (on) => { const pl = W.player; if (!pl?.root) return false; pl.root.visible = !on; if (pl.sh) pl.sh.visible = !on; return !pl.root.visible; };
      window.__worldSolo = (id) => {
        const out = [];
        for (const s of ['seed', 'plant', 'reveal']) {
          const mesh = W.meshes?.[s], X = mesh?.geometry?.attributes?.iMisc, S = mesh?.geometry?.attributes?.iSize;
          const n = mesh?.geometry?.instanceCount || 0;
          if (!X || !S) continue;
          if (!W._soloBak) W._soloBak = {};
          if (!W._soloBak[s]) W._soloBak[s] = Float32Array.from(S.array);
          S.array.set(W._soloBak[s]);
          for (let i = 0; i < n; i++) {
            const pid = X.getX(i);
            if (id != null && Math.abs(pid - id) > 0.5) S.setXY(i, 0, 0);
            else if (id != null) out.push({ seg: s, id: pid, size: [S.getX(i), S.getY(i)] });
          }
          S.needsUpdate = true;
        }
        return out;
      };

      window.__worldCamInfo = () => {
        const c = W.camera?.position, t = { x: W.pos.x, z: W.pos.y, pitch: W.pitch, dist: W.dist, yaw: W.yaw, near: W.camera?.near, far: W.camera?.far };
        const near = [];
        const by = W.app?.byId?.();
        if (c && by) {
          for (const p of by.values()) {
            const q = W.L?.pos.get(p.i); if (!q) continue;
            const dx = q.x - c.x, dy = 0 - c.y, dz = q.z - c.z;
            const d = Math.hypot(dx, dy, dz), vz = -((q.x * 0) /*placeholder*/);
            near.push({ id: p.i, seg: p.seg, kind: p.kind, d: +d.toFixed(2), x: +q.x.toFixed(2), z: +q.z.toFixed(2) });
          }
          near.sort((a,b)=>a.d-b.d);
        }
        return { cam: c ? { x:+c.x.toFixed(2), y:+c.y.toFixed(2), z:+c.z.toFixed(2) } : null, view: t, closest: near.slice(0, 12) };
      };
      window.__worldAt = (id) => {
        const p = W.app?.byId?.().get(+id), q = W.L?.pos.get(+id), st = p && stateOf(p), hit = p && atlasHit(p);
        if (!p || !q) return null;
        return { id: p.i, seg: p.seg, kind: p.kind || null, k: st.k, left: st.left, x: +q.x.toFixed(3), z: +q.z.toFixed(3), art: hit?.seg || null, fallback: !!(hit && hit.seg !== p.seg) };
      };
      window.__worldScanPlots = (maxW = 280, maxH = 160) => {
        if (!W?.renderer || !W.L?.plots) return { error: 'no world' };
        const r = W.renderer, cam = W.camera, scene = W.scene, plots = W.L.plots;
        const pr = r.getPixelRatio(), ow = W.size.w, oh = W.size.h;
        const saved = { x: W.pos.x, z: W.pos.y, yaw: W.yaw, pitch: W.pitch, dist: W.dist, distCur: W.distCur };
        r.setPixelRatio(1);
        r.setSize(maxW, maxH, false);
        cam.aspect = maxW / Math.max(1, maxH);
        cam.updateProjectionMatrix();
        const gl = r.getContext();
        const buf = new Uint8Array(maxW * maxH * 4);
        const flags = [], samples = [];
        let rendered = 0;
        try {
          for (let i = 0; i < plots.length; i++) {
            const p = plots[i];
            W.pos.set(p.x, p.z); W.vel.set(0, 0);
            W.yaw = 0.4; W.pitch = 0.72; W.dist = Math.min(22, 9 + p.n * 0.12); W.distCur = W.dist;
            snapCam();
            r.render(scene, cam);
            gl.readPixels(0, 0, maxW, maxH, gl.RGBA, gl.UNSIGNED_BYTE, buf);
            let sum = 0, nBlack = 0, nWhite = 0, nMagenta = 0, nLime = 0, n = maxW * maxH;
            for (let k = 0; k < buf.length; k += 4) {
              const R = buf[k], G = buf[k + 1], B = buf[k + 2];
              const lum = (R * 3 + G * 6 + B) / 10;
              sum += lum;
              if (lum < 6) nBlack++;
              if (lum > 250) nWhite++;
              if (R > 200 && B > 200 && G < 90) nMagenta++;
              if (G > 230 && R < 90 && B < 90) nLime++;
            }
            const mean = sum / n;
            const rec = { i, n: p.n, owner: p.owner, ids: p.ids.slice(0, 3), x: +p.x.toFixed(2), z: +p.z.toFixed(2), mean: +mean.toFixed(1), black: +(nBlack / n).toFixed(3), white: +(nWhite / n).toFixed(3), magenta: +(nMagenta / n).toFixed(4), lime: +(nLime / n).toFixed(4) };
            if (i % 90 === 0) samples.push(rec);
            if (mean < 5 || mean > 248 || nMagenta / n > 0.008 || nLime / n > 0.025 || nBlack / n > 0.92 || nWhite / n > 0.85) flags.push(rec);
            rendered++;
          }
        } finally {
          W.pos.set(saved.x, saved.z); W.yaw = saved.yaw; W.pitch = saved.pitch; W.dist = saved.dist; W.distCur = saved.distCur;
          snapCam();
          r.setPixelRatio(pr);
          try { resize(); } catch {}
        }
        return { n: plots.length, rendered, flags, samples };
      };
      window.__worldSurface = () => ({
        under: burrowing(), depth: +(W.depth || 0).toFixed(2),
        pondD: +pondDist().toFixed(2),
        vis: {
          ground: !!W.ground?.visible, pads: !!W.lilyPads?.visible, trees: !!W.pineTrees?.visible,
          wall: !!W.pondWall?.visible, plug: !!W.pondPlug?.visible, cap: !!W.underCap?.visible, lip: !!W.pondLip?.visible,
          soil: !!W.plotSoil?.visible, flowers: !!W.flowers?.visible,
        }
      });
      window.__worldBounds = () => W.L ? { ...W.L.bounds, pond: { x: W.L.pond.x, z: W.L.pond.z, r: 7.5 } } : null;
      window.__worldShowThirst = () => { showThirstList(); return !!(thirstPop() && !thirstPop().hidden); };
      window.__worldFindMenu = (on) => { findMenu(on !== false); return !($('.wd-find-menu', W.root)?.hidden); };
      window.__worldClosePops = () => { closePhotoPreview(); closeThirst(); closeOverview(); closeSheet(); findMenu(false); hideSuggest(); if (W.tour) finishTour(true); const h = $('.wd-help', W.root); if (h) h.classList.add('gone'); W.root?.classList.add('hint-gone'); };

      window.__worldFadeAudit = () => {
        if (!W?.camera || !W.shadow) return { error: 'no world' };
        const cam = W.camera, hideId = W.common?.uHide?.value ?? W.pid ?? -1;
        const under = (W.common?.uUnder?.value || 0) > 0.5;
        const inv = cam.matrixWorldInverse;
        const v = new THREE.Vector3();
        const viewZ = (x, y, z) => { v.set(x, y, z).applyMatrix4(inv); return -v.z; };
        const fadeAt = (depth, vH, pad) => {
          const vFog = depth - pad;
          const near0 = under ? 0.25 : (1.35 + vH * 0.3);
          const near1 = under ? 1.15 : (2.7 + vH * 0.55);
          let t = Math.max(0, Math.min(1, (vFog - near0) / Math.max(near1 - near0, 0.001)));
          t = t * t * (3 - 2 * t);
          return t * t;
        };
        const mismatches = [], midfade = [];
        const byId = W.app.byId();
        const sh = W.shadow, shN = sh.count || 0, shIds = sh.geometry.attributes.iShId, shHs = sh.geometry.attributes.iShH;
        for (let i = 0; i < shN; i++) {
          const id = shIds ? shIds.getX(i) : null;
          if (id != null && Math.abs(id - hideId) < 0.5) continue;
          let instH = shHs ? shHs.getX(i) : 1, instW = instH, instPos = null, hover = 0;
          for (const s of ['seed', 'plant', 'reveal']) {
            const mesh = W.meshes?.[s], Xx = mesh?.geometry?.attributes?.iMisc, Ss = mesh?.geometry?.attributes?.iSize, Pp = mesh?.geometry?.attributes?.iPos, Aa = mesh?.geometry?.attributes?.iAnim;
            const nn = mesh?.visible ? (mesh.geometry.instanceCount || 0) : 0;
            if (!Xx) continue;
            for (let j = 0; j < nn; j++) {
              if (Math.abs(Xx.getX(j) - id) < 0.5) {
                instH = Ss.getY(j); instW = Ss.getX(j);
                instPos = [Pp.getX(j), Pp.getY(j), Pp.getZ(j)];
                hover = Aa ? Aa.getZ(j) : 0;
                break;
              }
            }
            if (instPos) break;
          }
          if (!instPos) { mismatches.push({ id, reason: 'no-sprite' }); continue; }
          const pad = Math.max(instW, instH) * 0.55;
          const depthS = viewZ(instPos[0], hover, instPos[2]);
          const depthSh = viewZ(instPos[0], 0.13, instPos[2]);
          const shPadAttr = W.shadow.geometry.attributes.iShPad;
          const shYAttr = W.shadow.geometry.attributes.iShY;
          const livePad = shPadAttr ? shPadAttr.getX(i) : 0;
          const liveY = shYAttr ? shYAttr.getX(i) : 0.13;
          const depthLive = viewZ(instPos[0], liveY, instPos[2]);
          const fs = fadeAt(depthS, instH, pad);
          const fsh = fadeAt(depthLive, instH, livePad);
          if (fs < 0.08 && fsh >= 0.08) mismatches.push({ id, reason: 'shadow-visible-sprite-gone', fs: +fs.toFixed(4), fsh: +fsh.toFixed(4), depthS: +depthS.toFixed(2), depthSh: +depthLive.toFixed(2), h: +instH.toFixed(2), pad: +pad.toFixed(2), livePad: +livePad.toFixed(2), x: +instPos[0].toFixed(2), z: +instPos[2].toFixed(2) });
          else if (fs > 0.08 && fs < 0.65) midfade.push({ id, fs: +fs.toFixed(3), fsh: +fsh.toFixed(3), h: +instH.toFixed(2), x: +instPos[0].toFixed(2), z: +instPos[2].toFixed(2) });
        }
        return { night: !!W.night, mismatchN: mismatches.length, mismatches: mismatches.slice(0, 30), midfadeN: midfade.length, midfade: midfade.slice(0, 20), cam: { x: +cam.position.x.toFixed(2), y: +cam.position.y.toFixed(2), z: +cam.position.z.toFixed(2), pitch: W.pitch, dist: W.dist, yaw: W.yaw, pos: [+W.pos.x.toFixed(2), +W.pos.y.toFixed(2)] } };
      };
      window.__worldBlobs = () => {
        const byId = W.app?.byId?.(); if (!byId) return { error: 'no data' };
        const fallback = [], none = [], ghost = [];
        let billed = 0;
        for (const p of byId.values()) {
          if (!W.L?.pos.get(p.i)) continue;
          billed++;
          const cur = W.atl?.[p.seg]?.sg?.cells?.[p.i];
          const hit = atlasHit(p);
          if (cur && cur[2] > 0 && cur[3] > 0) continue;
          if (hit) fallback.push({ id: p.i, seg: p.seg, art: hit.seg });
          else none.push({ id: p.i, seg: p.seg });
        }
        for (const s of ['seed', 'plant', 'reveal']) {
          const mesh = W.meshes?.[s], R = mesh?.geometry?.attributes?.iRect, X = mesh?.geometry?.attributes?.iMisc;
          const n = mesh?.geometry?.instanceCount || 0;
          if (!R) continue;
          for (let i = 0; i < n; i++) {
            if (R.getZ(i) > 0) continue;
            ghost.push({ seg: s, i, id: X ? X.getX(i) : null });
          }
        }
        const scramble = [], texMismatch = [];
        const SC = { seed: 0.05, plant: 0.064, reveal: 0.048 };
        for (const s of ['seed', 'plant', 'reveal']) {
          const at = W.atl?.[s], sg = at?.sg, sz = texSize(at?.d);
          if (sg && sz.w && (sz.w !== sg.w || sz.h !== sg.h)) texMismatch.push({ seg: s, tex: [sz.w, sz.h], man: [sg.w, sg.h] });
          const mesh = W.meshes?.[s], Rr = mesh?.geometry?.attributes?.iRect, Ss = mesh?.geometry?.attributes?.iSize, Xx = mesh?.geometry?.attributes?.iMisc;
          const nn = mesh?.geometry?.instanceCount || 0;
          if (!Rr || !Ss || !Xx) continue;
          for (let i = 0; i < nn; i++) {
            const id = Xx.getX(i), p = byId.get(id), hit = atlasHit(p), use = hit?.sg, cell = hit?.cell;
            if (!use || !cell) { scramble.push({ id, seg: s, reason: 'no-cell' }); continue; }
            const [x, y, cw, ch] = cell;
            const expU = [(x + 0.02) / use.w, 1 - (y + ch - 0.02) / use.h, (cw - 0.04) / use.w, (ch - 0.04) / use.h];
            const sc = SC[p?.seg] || SC[hit?.seg] || SC[s];
            const expS = [cw * sc, ch * sc];
            const ru = [Rr.getX(i), Rr.getY(i), Rr.getZ(i), Rr.getW(i)], rs = [Ss.getX(i), Ss.getY(i)];
            const uvBad = expU.some((v, k) => Math.abs(v - ru[k]) > 1e-4);
            const szBad = expS.some((v, k) => Math.abs(v - rs[k]) > 1e-3);
            const aspect = rs[0] / Math.max(rs[1], 1e-6), expA = expS[0] / Math.max(expS[1], 1e-6);
            if (uvBad || szBad || Math.abs(aspect - expA) > 0.02) scramble.push({ id, seg: s, uvBad, szBad, aspect: +aspect.toFixed(3), expA: +expA.toFixed(3), size: rs.map((v) => +v.toFixed(3)), expSize: expS.map((v) => +v.toFixed(3)) });
          }
        }
        const hideId = W.common?.uHide?.value ?? W.pid ?? -1;
        const cam = W.camera?.position, under = (W.common?.uUnder?.value || 0) > 0.5;
        const orphans = [];
        const sh = W.shadow, shN = sh?.count || 0, shIds = sh?.geometry?.attributes?.iShId, shHs = sh?.geometry?.attributes?.iShH;
        for (let i = 0; i < shN; i++) {
          const id = shIds ? shIds.getX(i) : null;
          const p = id != null ? byId.get(id) : null;
          const hidden = id != null && Math.abs(id - hideId) < 0.5;
          let hasSprite = false, instH = 0, instW = 0, instHover = 0, instPos = null;
          if (p) {
            for (const s of ['seed', 'plant', 'reveal']) {
              const mesh = W.meshes?.[s], Xx = mesh?.geometry?.attributes?.iMisc, Ss = mesh?.geometry?.attributes?.iSize, Pp = mesh?.geometry?.attributes?.iPos, Aa = mesh?.geometry?.attributes?.iAnim;
              const nn = mesh?.visible ? (mesh.geometry.instanceCount || 0) : 0;
              if (!Xx) continue;
              for (let j = 0; j < nn; j++) {
                if (Math.abs(Xx.getX(j) - id) < 0.5) {
                  hasSprite = (mesh.geometry.attributes.iRect?.getZ(j) || 0) > 0;
                  instH = Ss ? Ss.getY(j) : 0;
                  instW = Ss ? Ss.getX(j) : 0;
                  instHover = Aa ? Aa.getZ(j) : 0;
                  instPos = Pp ? [Pp.getX(j), Pp.getY(j), Pp.getZ(j)] : null;
                  break;
                }
              }
              if (hasSprite) break;
            }
          }
          let fadedSprite = false, fadedShadow = false, strayShadow = false;
          if (hasSprite && cam && instPos) {
            const vH = instH || (shHs ? shHs.getX(i) : 1);
            const pad = Math.max(instW || vH, vH) * 0.55;
            const hover = instHover || 0;
            const inv = W.camera.matrixWorldInverse, tv = new THREE.Vector3();
            const viewZ = (x, y, z) => { tv.set(x, y, z).applyMatrix4(inv); return -tv.z; };
            const fadeAt = (depth, p) => {
              const vFog = depth - p;
              const near0 = under ? 0.25 : (1.35 + vH * 0.3);
              const near1 = under ? 1.15 : (2.7 + vH * 0.55);
              let t = Math.max(0, Math.min(1, (vFog - near0) / Math.max(near1 - near0, 0.001)));
              t = t * t * (3 - 2 * t);
              return t * t;
            };
            const shPadAttr = sh?.geometry?.attributes?.iShPad, shYAttr = sh?.geometry?.attributes?.iShY;
            const livePad = shPadAttr ? shPadAttr.getX(i) : 0;
            const liveY = shYAttr ? shYAttr.getX(i) : 0.13;
            const fs = fadeAt(viewZ(instPos[0], hover, instPos[2]), pad);
            const fsh = fadeAt(viewZ(instPos[0], liveY, instPos[2]), livePad);
            fadedSprite = fs < 0.08;
            fadedShadow = fsh < 0.08;
            // Sprite and shadow must use the same pad and root. A visible shadow with a discarded sprite is a fail.
            strayShadow = fadedSprite && !fadedShadow;
          }
          if (hidden) orphans.push({ i, id, reason: 'hidden-player' });
          else if (!hasSprite) orphans.push({ i, id, reason: 'no-sprite' });
          else if (strayShadow) orphans.push({ i, id, reason: 'shadow-visible-sprite-gone' });
          else if (fadedSprite && fadedShadow) orphans.push({ i, id, reason: 'near-faded' });
        }
        const spriteN = ['seed', 'plant', 'reveal'].reduce((n, s) => n + (W.meshes?.[s]?.visible ? (W.meshes[s].geometry.instanceCount || 0) : 0), 0);
        const hiddenShadows = orphans.filter((o) => o.reason === 'hidden-player' || o.reason === 'near-faded');
        const realOrphans = orphans.filter((o) => o.reason !== 'hidden-player' && o.reason !== 'near-faded');
        return { billed, fallback: fallback.length, none: none.length, ghosts: ghost.length, fallbackIds: fallback.slice(0, 40), noneIds: none.slice(0, 40), ghost, scramble: scramble.length, scrambleIds: scramble.slice(0, 40), texMismatch, orphans: realOrphans.length, orphanIds: realOrphans.slice(0, 40), hiddenShadows: hiddenShadows.length, hiddenShadowIds: hiddenShadows.slice(0, 20), shadows: shN, sprites: spriteN };
      };
      window.__worldNearby = (r = 8) => {
        if (!W?.scene) return [];
        const px = W.pos.x, pz = W.pos.y, out = [];
        const mat = new THREE.Matrix4(), pos = new THREE.Vector3(), sc = new THREE.Vector3(), q = new THREE.Quaternion(), col = new THREE.Color();
        W.scene.traverse((o) => {
          if (!o.isMesh && !o.isInstancedMesh && !o.isSprite) return;
          const typ = o.geometry?.type || (o.isSprite ? 'Sprite' : '');
          const hex0 = o.material?.color ? '#' + o.material.color.getHexString() : null;
          if (o.isInstancedMesh) {
            const n = Math.min(o.count || 0, 5000);
            for (let i = 0; i < n; i++) {
              o.getMatrixAt(i, mat); mat.decompose(pos, q, sc);
              if (Math.hypot(pos.x - px, pos.z - pz) > r) continue;
              let hx = hex0;
              if (o.instanceColor) { o.getColorAt(i, col); hx = '#' + col.getHexString(); }
              out.push({ inst: i, typ, r: o.geometry?.parameters?.radius ?? null, x: +pos.x.toFixed(2), y: +pos.y.toFixed(2), z: +pos.z.toFixed(2), sx: +sc.x.toFixed(2), sy: +sc.y.toFixed(2), sz: +sc.z.toFixed(2), hex: hx, vis: o.visible });
            }
          } else {
            const p = new THREE.Vector3();
            try { o.getWorldPosition(p); } catch { return; }
            if (Math.hypot(p.x - px, p.z - pz) > r) return;
            const sc2 = new THREE.Vector3(); o.getWorldScale(sc2);
            out.push({ typ, r: o.geometry?.parameters?.radius ?? null, x: +p.x.toFixed(2), y: +p.y.toFixed(2), z: +p.z.toFixed(2), sx: +sc2.x.toFixed(2), sy: +sc2.y.toFixed(2), sz: +sc2.z.toFixed(2), hex: hex0, vis: o.visible, player: o === W.player?.mesh || o === W.player?.root || o.parent === W.player?.body });
          }
        });
        return { pos: { x: +px.toFixed(2), z: +pz.toFixed(2) }, pid: W.pid, playerType: W.player?.mesh?.geometry?.type, playerHex: W.player?.mesh?.material?.color ? '#' + W.player.mesh.material.color.getHexString() : null, n: out.length, items: out };
      };

      window.__worldOver = (kind) => {
        const t = window.__worldFind(kind); if (!t) return null;
        W.pos.set(t.x, t.z); W.vel.set(0, 0); collide();
        if (W.player?.style?.mode === 'float') W.hover = clearanceAt(W.pos.x, W.pos.y, 0);
        W.yaw = 0.95; W.pitch = 0.32; W.dist = kind === 'pond' ? 11 : 9.5; snapCam(); updatePlot();
        return { ...t, x: W.pos.x, z: W.pos.y, hover: W.hover, inWater: !!W.player?.a?.inWater, depth: W.depth, under: burrowing() };
      };
      window.__worldFind = (kind) => {
        if (!W) return null;
        if (kind === 'pond') return { x: W.L.pond.x, z: W.L.pond.z, r: 7.5 };
        if (kind === 'tree') { let best = null, bd = 1e9, inner = true;
          const consider = (onlyInner) => { for (const c of W.colliders) { if (!c.tree || (c.h || 0) < 2) continue; if (onlyInner && heightAt(c.x, c.z) > 0.4) continue; const d = Math.hypot(c.x - W.pos.x, c.z - W.pos.y); if (d < bd) { bd = d; best = { x: c.x, z: c.z, h: +c.h.toFixed(2), r: c.r, d: +d.toFixed(2), ground: +heightAt(c.x,c.z).toFixed(2) }; } } };
          consider(true); if (!best) { bd = 1e9; consider(false); } return best; }
        if (kind === 'sign') { let best = null, bd = 1e9; for (const c of W.colliders) { if (!c.sign) continue; const d = Math.hypot(c.x - W.pos.x, c.z - W.pos.y); if (d < bd) { bd = d; best = { x: c.x, z: c.z, h: c.h, r: c.r, d: +d.toFixed(2) }; } } return best; }
        return null;
      };

  publishWorldStats();
}

function frame(now) {
  if (!W || W.paused) return;
  W.raf = requestAnimationFrame(frame);
  const t0 = performance.now();
  try { tickWorld(now); } catch (e) { worldCaught(e); }
  W.jsMs = performance.now() - t0;
}
function tickPad(dt) {
  const pads = (typeof navigator !== 'undefined' && navigator.getGamepads) ? navigator.getGamepads() : null;
  if (!pads) return;
  let gp = null;
  for (let i = 0; i < pads.length; i++) if (pads[i]?.connected && pads[i].axes?.length >= 2) { gp = pads[i]; break; }
  if (!gp) {
    if (W.joy?.pad) { W.joyCoast = { x: W.joy.x, y: W.joy.y }; W.joy = null; joyUI(); }
    return;
  }
  const ax = (i, d = 0.18) => { const v = gp.axes[i] || 0; return Math.abs(v) < d ? 0 : (v - Math.sign(v) * d) / (1 - d); };
  const lx = ax(0), ly = ax(1), rx = ax(2), ry = ax(3);
  const pointerJoy = [...(W.pointers?.values?.() || [])].some((p) => p.type === 'joy');
  if (!pointerJoy) {
    if (lx || ly) { W.joy = { x: lx, y: ly, bx: 0, by: 0, pad: true }; W.joyCoast = null; }
    else if (W.joy?.pad) { W.joyCoast = { x: W.joy.x, y: W.joy.y }; W.joy = null; joyUI(); }
  }
  W.yaw -= rx * dt * 2.15;
  W.pitch = clamp(W.pitch + ry * dt * 1.35, 0.16, 1.25);
  const pressed = (i) => !!(gp.buttons[i]?.pressed);
  if (isSeed()) {
    if (pressed(0) || pressed(6)) W.flyHold = -1;
    else if (pressed(1) || pressed(7) || pressed(2)) W.flyHold = 1;
  } else if (pressed(0) || pressed(7)) W.flyHold = 1;
  else if (pressed(1) || pressed(6)) W.flyHold = -1;
}

function tickWorld(now) {
  if (!W._hooks) installDebugHooks();
  const real = Math.max(0, (now - W.last) / 1000), dt = Math.min(0.05, real); W.last = now; W.t += dt; W.common.uTime.value = W.t; W.slowTick++;
  W.windT = (W.windT || 0) + dt;
  if (W.common.uWind) {
    const gust = 0.72 + 0.28 * Math.sin(W.windT * 0.31) + 0.12 * Math.sin(W.windT * 0.73 + 1.1);
    W.common.uWind.value = W.motion ? gust : 0;
    const ang = 0.35 + Math.sin(W.windT * 0.07) * 0.4;
    W.common.uWindDir.value.set(Math.cos(ang), Math.sin(ang));
  }
  try { tickPad(dt); } catch {}
  W.frames++; if (real < 1) W.fpsT += real;
  if (W.fpsT >= 1) {
    W.fps = Math.round(W.frames / W.fpsT); W.frames = 0; W.fpsT = 0;
    W.fpsSmooth = W.fpsSmooth == null ? W.fps : W.fpsSmooth * 0.65 + W.fps * 0.35;
    publishWorldStats();
    tickAutoQuality();
  }
  const pl = W.player;
  if (pl && W.mode !== 'form') {
    const K = W.keys; let ix = (K.has('d') || K.has('arrowright') ? 1 : 0) - (K.has('a') || K.has('arrowleft') ? 1 : 0), iy = (K.has('w') || K.has('arrowup') ? 1 : 0) - (K.has('s') || K.has('arrowdown') ? 1 : 0);
    if (K.has('q')) W.yaw += dt * 1.8; if (K.has('e')) W.yaw -= dt * 1.8;
    if (!W.pointers.size) {
      const dec = Math.exp(-(W.lookTouch ? 3.4 : 8.2) * dt);
      W.lookVx = (W.lookVx || 0) * dec; W.lookVy = (W.lookVy || 0) * dec;
      if (Math.abs(W.lookVx) > 0.004) { W.yaw -= W.lookVx * dt; W.idle = 0; }
      if (Math.abs(W.lookVy) > 0.004) W.pitch = clamp(W.pitch + W.lookVy * dt, 0.16, 1.25);
    }
    if (W.joy) { ix = W.joy.x; iy = -W.joy.y; }
    else if (W.joyCoast) {
      const c = W.joyCoast, dec = Math.exp(-4.0 * dt);
      c.x *= dec; c.y *= dec;
      if (Math.hypot(c.x, c.y) < 0.045) W.joyCoast = null;
      else { ix = c.x; iy = -c.y; }
    }
    let l = Math.hypot(ix, iy);
    const dead = W.joy ? 0.14 : 0;
    if (l < dead) { ix = 0; iy = 0; l = 0; }
    else if (l > 0) { const t = Math.min(1, (l - dead) / (1 - dead)); const c = t * t * (3 - 2 * t); ix = ix / l * c; iy = iy / l * c; l = c; }
    if (W.sit) {
      if (l > 0.18 || W.flyHold || K.has(' ') || K.has('c') || K.has('z') || K.has('r')) { W.sit = null; sitUI(); }
      else { ix = 0; iy = 0; W.vel.set(0, 0); }
    }
    if (W.travel) { ix = 0; iy = 0; l = 0; W.vel.set(0, 0); }
    const st = pl.style, run = K.has('shift') || (W.joy && Math.hypot(W.joy.x, W.joy.y) > 0.88), base = 5.6 * st.speed * (run ? 1.9 : 1) * paceOf(st, pl.a);
    const sy = Math.sin(W.yaw), cy = Math.cos(W.yaw);
    let tx = (cy * ix - sy * iy) * base, tz = (-sy * ix - cy * iy) * base;
    const acc = st.mode === 'float' ? st.accel : 12, kk = 1 - Math.exp(-acc * dt); W.vel.x = lerp(W.vel.x, tx, kk); W.vel.y = lerp(W.vel.y, tz, kk);
    const ox = W.pos.x, oz = W.pos.y; W.pos.x += W.vel.x * dt; W.pos.y += W.vel.y * dt; stepBurrow(dt, K); collide();
    const moved = Math.hypot(W.pos.x - ox, W.pos.y - oz), sp = moved / Math.max(dt, 1e-4);
    if (moved > 0.0005) { if (moved < 1.5 && Number.isFinite(moved)) W.walked = (W.walked || 0) + moved; W.idle = 0; }
    else if (K.has('q') || K.has('e') || W.flyHold) W.idle = 0;
    else W.idle = (W.idle || 0) + dt;
    if (!W.sit && W.motion && W.idle > 14 && !burrowing()) W.yaw += dt * 0.14 * Math.min(1, (W.idle - 14) / 3);
    pl.m = lerp(pl.m, clamp(sp / (5.6 * st.speed), 0, 1), 1 - Math.exp(-10 * dt));
    if (Math.abs(ix) > 0.2) pl.a.face = ix > 0 ? 1 : -1;
    const a = pl.a; a.dist += moved;
    if (st.mode === 'walk') {
      const prev = a.ph; a.ph += moved * st.k * st.freq; if (moved < 1e-4) a.ph = lerp(a.ph, Math.round(a.ph / Math.PI) * Math.PI, 1 - Math.exp(-8 * dt));
      if (st.key === 'roll' || st.key === 'tumble') { if (moved > 1e-4) a.roll += moved / 0.55; else a.roll = lerp(a.roll, Math.round(a.roll / (Math.PI * 2)) * Math.PI * 2, 1 - Math.exp(-5 * dt)); }
      if (st.key === 'twirl') { if (moved > 1e-4) a.spin += moved * 1.4; else a.spin = lerp(a.spin, Math.round(a.spin / (Math.PI * 2)) * Math.PI * 2, 1 - Math.exp(-6 * dt)); }
      const stepped = moved > 1e-4 && Math.floor(a.ph / Math.PI) !== Math.floor(prev / Math.PI);
      if (stepped && st.key === 'stomp') { W.shake = coarse() ? 0.035 : 0.1; emit(W.pos.x, 0.2, W.pos.y, 0xc9a27a, coarse() ? 2 : 5, 0.6, 0.8); AMB.thud(); }
      if (stepped && (st.key === 'bounce' || st.key === 'hop' || st.key === 'puff-hop' || st.key === 'tumble')) emit(W.pos.x, 0.15, W.pos.y, 0xd8c39a, 2, 0.4, 0.5);
      if (st.key === 'paddle' && a.inWater && moved > 1e-4 && Math.random() < 0.3) emit(W.pos.x, 0.1, W.pos.y, 0xbfe8ff, 1, 0.5, 0.4);
    } else {
      // spirits glide above the ground and climb early so they clear trees, signs, plants and hills
      if (W.flyHold) W.flyBias = clamp((W.flyBias || 0) + W.flyHold * dt * 3.2, -1, 3.6);
      else {
        if (K.has(' ') || K.has('r')) W.flyBias = clamp((W.flyBias || 0) + dt * 3.2, -1, 3.6);
        if (K.has('c') || K.has('z')) W.flyBias = clamp((W.flyBias || 0) - dt * 3.2, -1, 3.6);
      }
      const want = clearanceAt(W.pos.x, W.pos.y, 4);
      W.hover = W.motion ? lerp(W.hover, want, 1 - Math.exp(-9 * dt)) : want;
      if (st.trail && pl.m > 0.1 && !W.lowFx && Math.random() < (st.key === 'flicker' || st.key === 'orbit' ? 0.85 : 0.55)) emit(W.pos.x, W.hover + pl.h * 0.25, W.pos.y, st.trail, (st.key === 'flicker' || st.key === 'orbit') ? 2 : 1, 0.45, 0.22);
    }
    const o = animate(st, a, pl.m, W.t, dt, W.motion ? 1 : 0.25);
    pl.root.position.set(W.pos.x, 0, W.pos.y); pl.face.rotation.y = W.yaw;
    const ground = heightAt(W.pos.x, W.pos.y), dug = burrowing();
    const baseY = st.mode === 'float' ? W.hover + pl.h / 2 : dug ? ground - W.depth + (pl.pivotC ? pl.h / 2 : 0) : ground + (st.key === 'paddle' && a.inWater ? 0.05 : 0.06) + (pl.pivotC ? pl.h / 2 : 0);
    pl.body.position.set(o.lat * a.face, baseY + o.y, 0); pl.body.rotation.z = o.tilt; pl.body.scale.set(o.sx * a.face, o.sy, 1);
    const lift = st.mode === 'float' ? W.hover + o.y : dug ? W.depth : o.y, ss = clamp(1 - lift * 0.18, 0.45, 1);
    pl.sh.scale.set(ss, 1, ss);
    if (dug && pl.m > 0.12 && !W.lowFx && Math.random() < (W.motion ? 0.7 : 0.2)) {
      emitDirt(W.pos.x, ground - W.depth * 0.4, W.pos.y, 0xc4a06a, 1, 0.45, 0.2);
      if (Math.random() < 0.5) emitDirt(W.pos.x, ground + 0.16, W.pos.y, 0xb5895c, 1, 0.35, 0.45);
    }
    if (pl.glow) {
      const pulse = (pl.style.glow ? 0.72 : 0.42) + Math.sin(W.t * (st.key === 'flicker' ? 11 : st.key === 'orbit' ? 4.2 : 2.6)) * 0.16 * W.motion;
      pl.glow.material.opacity = pulse;
      const gs = pl.h * (1.55 + Math.sin(W.t * 2.4) * 0.12 * W.motion);
      pl.glow.scale.set(gs, gs, 1);
    }
    const close = dug ? 0 : 1 - smooth(2.3, 7.6, W.distCur == null ? W.dist : W.distCur);
    const camY = st.mode === 'float' ? 1.55 + W.hover * 0.88 : dug ? ground - Math.min(Math.max(W.depth * 0.28, 0.35), 0.65) : 1.15 + ground + close * 0.32;
    if (W.travel && (l > 0.18 || W.flyHold || K.has(' ') || K.has('c') || K.has('z') || K.has('r'))) W.travel = null;
    if (W.flyIn > 0) { W.flyIn = Math.max(0, W.flyIn - dt); if (moved > 0.02 || W.joy || W.keys.size) W.flyIn = 0; }
    const touring = tickTour(dt), traveling = !touring && tickTravel(dt);
    if (!touring && !traveling && W.intro) {
      W.intro.t += dt;
      const u = Math.min(1, W.intro.t / W.intro.dur);
      const e1 = smooth(0, 0.48, u), e2 = smooth(0.38, 1, u);
      const L = W.L, sx = L.pond.x, sz = L.pond.z;
      const phone = !!(W.size && W.size.w < W.size.h);
      const midX = lerp(sx, W.pos.x, 0.28), midZ = lerp(sz, W.pos.y, 0.28);
      W.yaw = lerp((W.intro.yaw0 ?? W.yaw), (W.intro.yaw1 ?? W.yaw), e2);
      W.pitch = lerp(lerp(0.82, 0.56, e1), phone ? 0.48 : 0.38, e2);
      W.dist = lerp(lerp(58, 26, e1), phone ? 10.6 : 8.8, e2);
      W.distCur = W.dist;
      W.camT.set(
        lerp(lerp(sx, midX, e1), W.pos.x, e2),
        lerp(lerp(heightAt(sx, sz) + 14, heightAt(midX, midZ) + 6.5, e1), camY, e2),
        lerp(lerp(sz, midZ, e1), W.pos.y, e2),
      );
      placeCam(1);
      const el = $('.wd-intro', W.root);
      if (el) {
        el.style.opacity = String(u < 0.08 ? u / 0.08 : u > 0.7 ? Math.max(0, (1 - u) / 0.3) : 1);
        const sub = $('.wd-intro-sub', el);
        if (sub) sub.style.opacity = String(smooth(0.1, 0.26, u) * (1 - smooth(0.78, 0.96, u)));
      }
      if (u >= 1) finishIntro(false);
    } else if (!touring && !traveling) {
    const intro = W.flyIn > 0, fol = 1 - Math.exp(-(intro ? 1.8 : 5.6) * dt), pk = intro ? 1 - Math.exp(-2.2 * dt) : (W.motion ? 1 - Math.exp(-6.4 * dt) : 1);
    if (W.distCur == null) W.distCur = W.dist;
    else W.distCur += (W.dist - W.distCur) * (1 - Math.exp(-(intro ? 3.2 : 7.2) * dt));
    W.camT.set(lerp(W.camT.x, W.pos.x, fol), lerp(W.camT.y, camY, intro ? fol : 1 - Math.exp(-3.6 * dt)), lerp(W.camT.z, W.pos.y, fol));
    placeCam(pk);
    }
    fadeLocalNearCam();
    if (memorialWanted()) tickMemorial(dt);
    if (W.slowTick % 2 === 0) ensurePlayerVisible(false);
    if (!dug && W.mode !== 'form' && W.motion && (moved || 0) > 1.1 && pondDist() > POND_R) {
      W._dustAcc = (W._dustAcc || 0) + Math.min(4, moved) * dt;
      if (W._dustAcc > (W.lowFx ? 0.32 : 0.16)) {
        W._dustAcc = 0;
        const gnd = heightAt(W.pos.x, W.pos.y);
        const G = W.grid, gx = Math.round(W.pos.x) - G.x0, gz = Math.round(W.pos.y) - G.z0;
        const onPlot = G && gx >= 0 && gz >= 0 && gx < G.w && gz < G.h && G.a[gz * G.w + gx] > 0;
        emitDirt(W.pos.x, gnd + 0.04, W.pos.y, onPlot ? 0xb5895c : 0x86a85c, W.lowFx ? 2 : 5, 0.22, 0.4, 0.45);
      }
    }
    if (W.mole) { W.mole.visible = dug; if (dug) { W.mole.position.set(W.pos.x, ground + 0.1, W.pos.y); const pulse = 0.85 + Math.sin(W.t * 8) * 0.08 * pl.m; W.mole.scale.setScalar(pulse); W.mole.rotation.y += dt * 0.6 * pl.m; } }
    if (W.skylight) W.skylight.visible = false;
    if (W.underCap) {
      W.underCap.visible = dug;
      if (dug) {
        const cy = Math.min(ground, heightAt(W.camera.position.x, W.camera.position.z)) - 0.1;
        const capY = Math.max(cy, W.camera.position.y + 0.2);
        W.underCap.position.set(W.pos.x, capY, W.pos.y);
        const L = W.L;
        if (W.pondLip) W.pondLip.position.set(L.pond.x, capY + 0.012, L.pond.z);
        if (W.pondPlug) W.pondPlug.position.set(L.pond.x, capY - 0.015, L.pond.z);
        if (W.pondWall) {
          const bot = -BURROW_MAX - 0.55, top = capY + 0.02, h = Math.max(0.8, top - bot);
          W.pondWall.position.set(L.pond.x, (bot + top) / 2, L.pond.z);
          W.pondWall.scale.set(1, h / (W.pondWall.userData.h || 1), 1);
        }
      }
    }
    if (W.shaft) {
      const gap = pondDist() - (POND_R + 0.18);
      // Keep the cone inside the dirt, so it never paints an additive stripe on the pond wall.
      const slim = Math.min(1, Math.max(0, (gap - 0.22) / 1.6));
      W.shaft.visible = dug && !W.lowFx && slim > 0.08;
      if (W.shaft.visible) {
        const len = Math.max(0.6, W.depth + 0.3);
        W.shaft.position.set(W.pos.x, ground - len / 2, W.pos.y);
        W.shaft.scale.set(slim, len, slim);
        W.shaft.material.opacity = (0.12 + Math.sin(W.t * 3.2) * 0.04) * slim;
      }
    }
    applyUnderLook();
    tickBumps(dt); tickRibbon(); tickBurst();
    if (W.slowTick % 6 === 0) { updatePlot(); sitUI(); }
    if (W.slowTick % 180 === 0) saveWalk();
  } else {
    // attract mode behind the start panel: a slow orbit over the pond
    if (W.motion) W.yaw += dt * 0.06; W.camT.set(W.L.pond.x, 2, W.L.pond.z); W.pitch = 0.55; W.dist = 44; W.distCur = 44; placeCam(1);
  }
  if (W.slowTick % 2 === 0) updateLabels();
  if (W.hi > 0 && W.t > W.hiUntil) { W.hi = -1; W.labKey = null; } W.common.uHi.value = W.hi;
  const he = W.hi > 0 && W.pk?.get(W.hi); W.ring.visible = !!he; if (he) { W.ring.position.set(he.x, 0.16, he.z); const s = 1 + Math.sin(W.t * 5) * 0.12 * W.motion; W.ring.scale.set(s, 1, s); }
  if (!W.lowFx) { const pp = W.parts.geometry.attributes.position, pc = W.parts.geometry.attributes.color; let any = false; for (let i = 0; i < W.pl.length; i++) { const p = W.pl[i]; if (p.life > 0) { any = true; p.life -= dt * 1.4; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; const k = Math.max(0, p.life); pp.setXYZ(i, p.x, p.y, p.z); pc.setXYZ(i, p.c.r * k, p.c.g * k, p.c.b * k); } else pp.setXYZ(i, 0, -50, 0); } if (any || W.partsDirty) { pp.needsUpdate = true; pc.needsUpdate = true; } W.partsDirty = any; }
  if (W.dirt && W.dl) { const pp = W.dirt.geometry.attributes.position, pc = W.dirt.geometry.attributes.color; let any = false; for (let i = 0; i < W.dl.length; i++) { const p = W.dl[i]; if (p.life > 0) { any = true; p.life -= dt * (W.motion ? 0.85 : 1.6); p.vy -= 3.6 * dt; p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; const k = Math.max(0, p.life); pp.setXYZ(i, p.x, p.y, p.z); pc.setXYZ(i, p.c.r * k, p.c.g * k, p.c.b * k); } else pp.setXYZ(i, 0, -50, 0); } if (any || W.dirtDirty) { pp.needsUpdate = true; pc.needsUpdate = true; } W.dirtDirty = any; }
  tickRain(dt);
  tickSky(dt);
  if (W.slowTick % 6 === 0) drawMap();
  AMB.tick(W.night);
  if (W.slowTick % 4 === 0) updateThirstGlow();
  tickPulses();
  try { W.mp?.tick?.(dt); } catch {}
  if (!W.overOn) W.renderer.render(W.scene, W.camera);
  if (!W.readyAt) W.readyAt = performance.now();
}

function tickBumps(dt) {
  if (!W.common?.uBumpId) return;
  const ids = W.common.uBumpId.value, ages = W.common.uBumpAge.value;
  for (const b of W.bumps) b.age += dt;
  W.bumps = W.bumps.filter((b) => b.age < 0.85);
  if (W.mode === 'pocket' && !burrowing() && (W.player?.m || 0) > 0.22) {
    near(W.pos.x, W.pos.y, (c) => {
      if (!c.pocket || c.id === W.pid) return;
      const d = Math.hypot(c.x - W.pos.x, c.z - W.pos.y);
      if (d > 1.6 || d < 0.12) return;
      if (W.bumps.some((b) => b.id === c.id) || W.t - (c.bumpAt || -99) < 2.2 || W.bumps.length >= 8) return;
      c.bumpAt = W.t; W.bumps.push({ id: c.id, age: 0 });
    });
  }
  ids.fill(-1); ages.fill(0);
  for (let i = 0; i < W.bumps.length && i < 8; i++) { ids[i] = W.bumps[i].id; ages[i] = W.bumps[i].age / 0.7; }
}
function tickRibbon() {
  const mesh = W.ribbon; if (!mesh) return;
  if (!burrowing()) { if (W.ribbonPts.length && W.t - (W.ribbonPts[0]?.t || 0) > 2.6) { W.ribbonPts.length = 0; mesh.count = 0; } }
  else if (W.motion) {
    const last = W.ribbonPts[0], gap = W.lowFx ? 0.75 : 0.36;
    if (!last || Math.hypot(last.x - W.pos.x, last.z - W.pos.y) > gap) {
      W.ribbonPts.unshift({ x: W.pos.x, z: W.pos.y, y: heightAt(W.pos.x, W.pos.y) - W.depth + 0.04, t: W.t });
      const cap = W.lowFx ? 5 : 12; if (W.ribbonPts.length > cap) W.ribbonPts.length = cap;
    }
  }
  const o = TMP, pts = W.ribbonPts, life = 2.5;
  let n = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], age = W.t - p.t; if (age > life) continue;
    const k = 1 - age / life;
    o.position.set(p.x, p.y, p.z); o.rotation.set(0, 0, 0); o.scale.setScalar(0.9 + k * 1.4);
    o.updateMatrix(); mesh.setMatrixAt(n++, o.matrix);
  }
  mesh.count = n; mesh.instanceMatrix.needsUpdate = true;
}
function tickBurst() {
  const b = W.burst; if (!b || !b.visible) return;
  const k = W.burstLife > 0 ? (W.t - W.burstT) / W.burstLife : 1;
  if (k >= 1) { b.visible = false; b.material.opacity = 0; return; }
  b.scale.setScalar(0.5 + k * 3.1);
  b.material.opacity = 0.95 * (1 - k) * (1 - k * 0.35);
  b.rotation.y += 0.01;
}
function tickRain(dt) {
  if (W.memInside) { if (W.rain) W.rain.visible = false; return; }
  const mesh = W.rain; if (!mesh) return;
  const on = W.wx === 'rain' && !burrowing() && W.mode !== 'form' && W.motion;
  mesh.visible = on; W.splash.visible = on;
  if (!on) return;
  mesh.material.uniforms.uOp.value = W.night ? 0.55 : 0.82;
  mesh.material.uniforms.uCol.value.set(...raw(W.night ? 0xcfdcec : 0x56708c));
  W.splash.material.uniforms.uOp.value = W.night ? 0.35 : 0.75;
  const lite = W.lowFx && !W._pretty, n = lite ? W.rainN >> 1 : W.rainN; mesh.geometry.setDrawRange(0, n * 6);
  const c = W.camera.position, pp = mesh.geometry.attributes.position, e = W.camera.matrixWorld.elements;
  let rx = e[0], rz = e[2]; const rl = Math.hypot(rx, rz) || 1; rx = rx / rl * 0.026; rz = rz / rl * 0.026;
  const sa = W.splash.geometry.attributes.aSp, SA = W.splashA;
  for (let i = 0; i < n; i++) {
    const p = W.rainP[i];
    p.y -= (p.v || 8) * dt; p.x += 0.9 * dt;
    const gy = heightAt(p.x, p.z);
    if (p.y < Math.min(c.y, gy) - 8 || p.y < gy + 0.05) {
      if (!lite && p.y < gy + 0.05 && p.y > gy - 1 && (i & 1) === 0) { const k = W.splashI = (W.splashI + 1) % W.splashN; SA[k] = 0; sa.setXYZW(k, p.x, gy + 0.06, p.z, 0); }
      // spawn around a point between the camera and you, so the streaks fall where you are looking
      const a = Math.random() * 6.283, r = 1 + Math.sqrt(Math.random()) * 13, fx = c.x + (W.pos.x - c.x) * 0.65, fz = c.z + (W.pos.y - c.z) * 0.65;
      p.x = fx + Math.cos(a) * r; p.z = fz + Math.sin(a) * r;
      p.y = Math.max(c.y, gy) + 1 + Math.random() * 9; p.v = 10 + Math.random() * 5;
    }
    const L = 0.75, j = i * 4;
    pp.setXYZ(j, p.x - rx, p.y, p.z - rz); pp.setXYZ(j + 1, p.x + rx, p.y, p.z + rz);
    pp.setXYZ(j + 2, p.x - rx - 0.07, p.y - L, p.z - rz); pp.setXYZ(j + 3, p.x + rx - 0.07, p.y - L, p.z + rz);
  }
  pp.needsUpdate = true;
  for (let k = 0; k < W.splashN; k++) if (SA[k] < 1) { SA[k] = Math.min(1, SA[k] + dt * 2.2); sa.setW(k, SA[k]); }
  W.splash.geometry.instanceCount = lite ? 0 : W.splashN; sa.needsUpdate = true;
}

// ---------------- sound: soft generative garden ambience (WebAudio, no files). Off until you tap the speaker. ----------------
const AMB = { ctx: null, out: null, on: false, next: 0, wind: null,
  want() { try { return localStorage.getItem('world:sound') === '1'; } catch { return false; } },
  set(on) { this.on = on; try { localStorage.setItem('world:sound', on ? '1' : '0'); } catch {} if (on) this.wake(); else this.sleep(); },
  wake() { if (!this.on) return; if (!this.ctx) { const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return; try { this.ctx = new AC(); } catch { return; } this.out = this.ctx.createGain(); this.out.gain.value = 0.4; this.lp = this.ctx.createBiquadFilter(); this.lp.type = 'lowpass'; this.lp.Q.value = 0.7; this.lp.frequency.value = 12000; this.out.connect(this.lp); this.lp.connect(this.ctx.destination); }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {}); this.windOn(); this.waterOn(); this.rainOn(); this.padOn(); this.muffle(!!(W && burrowing())); },
  sleep() { this.windOff(); this.waterOff(); this.rainOff(); this.padOff(); this.next = 0; if (this.ctx && this.ctx.state === 'running') this.ctx.suspend().catch(() => {}); },
  windOn() { const c = this.ctx; if (!c || this.wind) return; const len = c.sampleRate * 2, b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0); let last = 0; for (let i = 0; i < len; i++) { last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = last * 3.5; }
    const s = c.createBufferSource(); s.buffer = b; s.loop = true; const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 500; const g = c.createGain(); g.gain.setValueAtTime(0.0001, c.currentTime); g.gain.exponentialRampToValueAtTime(0.11, c.currentTime + 2.2); s.connect(f); f.connect(g); g.connect(this.out); s.start(); this.wind = { s, g, f }; },
  windOff() { const w = this.wind; if (!w || !this.ctx) return; this.wind = null; const t = this.ctx.currentTime; try { w.g.gain.setTargetAtTime(0.0001, t, 0.3); w.s.stop(t + 1.5); } catch {} },
  padOn() { const c = this.ctx; if (!c || this.pad) return; const g = c.createGain(); g.gain.value = 0.0001; const f = c.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = 420; const o1 = c.createOscillator(), o2 = c.createOscillator(); o1.type = 'sine'; o2.type = 'sine'; o1.frequency.value = 73; o2.frequency.value = 110; o1.connect(g); o2.connect(g); g.connect(f); f.connect(this.out); o1.start(); o2.start(); this.pad = { o1, o2, g, f }; },
  padOff() { const p = this.pad; if (!p || !this.ctx) return; this.pad = null; const t = this.ctx.currentTime; try { p.g.gain.setTargetAtTime(0.0001, t, 0.4); p.o1.stop(t + 1.2); p.o2.stop(t + 1.2); } catch {} },
  _noise(lenMul, color) { const c = this.ctx, len = Math.floor(c.sampleRate * lenMul), b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0); let last = 0; for (let i = 0; i < len; i++) { const w = Math.random() * 2 - 1; last = color ? (last + 0.028 * w) / 1.028 : w; d[i] = color ? last * 3.2 : w * 0.6; } return b; },
  waterOn() { const c = this.ctx; if (!c || this.water) return; const s = c.createBufferSource(); s.buffer = this._noise(2, true); s.loop = true; const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 600; f.Q.value = 0.65; const g = c.createGain(); g.gain.value = 0.0001; s.connect(f); f.connect(g); g.connect(this.out); s.start(); this.water = { s, g, f }; },
  waterOff() { const w = this.water; if (!w || !this.ctx) return; this.water = null; const t = this.ctx.currentTime; try { w.g.gain.setTargetAtTime(0.0001, t, 0.25); w.s.stop(t + 1.2); } catch {} },
  rainOn() { const c = this.ctx; if (!c || this.rain) return; const s = c.createBufferSource(); s.buffer = this._noise(1.5, false); s.loop = true; const f = c.createBiquadFilter(); f.type = 'highpass'; f.frequency.value = 1800; const g = c.createGain(); g.gain.value = 0.0001; s.connect(f); f.connect(g); g.connect(this.out); s.start(); this.rain = { s, g }; },
  rainOff() { const w = this.rain; if (!w || !this.ctx) return; this.rain = null; const t = this.ctx.currentTime; try { w.g.gain.setTargetAtTime(0.0001, t, 0.3); w.s.stop(t + 1.2); } catch {} },
  tone(f0, f1, d, type, v, at) { const c = this.ctx, o = c.createOscillator(), g = c.createGain(); o.type = type; o.frequency.setValueAtTime(f0, at); o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), at + d); g.gain.setValueAtTime(0.0001, at); g.gain.exponentialRampToValueAtTime(v, at + 0.015); g.gain.exponentialRampToValueAtTime(0.0001, at + d); o.connect(g); g.connect(this.out); o.start(at); o.stop(at + d + 0.05); },
  tick(night) { const c = this.ctx; if (!this.on || !c || c.state !== 'running') return; if (!this.next || this.next < c.currentTime) this.next = c.currentTime + 0.2;
    const dug = !!(W && burrowing()), dusk = W ? (W.skyDusk || 0) : 0, sea = W ? seasonOf().name : 'summer', now = c.currentTime;
    if (this.water?.g && W) { const d = pondDist() - POND_R; const near = Math.max(0, 1 - d / 22); try { this.water.g.gain.setTargetAtTime(dug ? 0.0001 : 0.0001 + near * 0.11, now, 0.28); if (this.water.f) this.water.f.frequency.setTargetAtTime(560 + dusk * 80, now, 0.4); } catch {} }
    if (this.rain?.g && W) { try { this.rain.g.gain.setTargetAtTime(W.wx === 'rain' && !dug ? 0.045 : 0.0001, now, 0.3); } catch {} }
    if (this.wind?.g && W) {
      let wind = dug ? 0.0001 : (W.wx === 'rain' ? 0.065 : 0.11);
      if (sea === 'winter') wind *= 0.85; if (night) wind *= 0.82;
      try { this.wind.g.gain.setTargetAtTime(wind, now, 0.45); if (this.wind.f) this.wind.f.frequency.setTargetAtTime(night ? 380 : sea === 'winter' ? 700 : dusk > 0.3 ? 520 : 480, now, 0.5); } catch {}
    }
    if (this.pad?.g) {
      const g = dug ? 0.0001 : (night ? 0.015 : dusk > 0.3 ? 0.026 : 0.018);
      try { this.pad.g.gain.setTargetAtTime(g, now, 0.6); this.pad.o1.frequency.setTargetAtTime(night ? 65 : dusk > 0.3 ? 78 : 73, now, 0.8); this.pad.o2.frequency.setTargetAtTime(night ? 98 : dusk > 0.3 ? 117 : 110, now, 0.8); } catch {}
    }
    if (this.lp && !this.muffled) {
      const air = dug ? 360 : night ? 5000 : dusk > 0.3 ? 7600 : 12000;
      try { this.lp.frequency.setTargetAtTime(air, now, 0.7); } catch {}
    }
    while (this.next < c.currentTime + 0.4) { const at = this.next;
      if (night) { for (let i = 0; i < 3; i++) this.tone(4100, 3950, 0.045, 'sine', 0.012, at + i * 0.08); this.next += 1.1 + Math.random() * 1.8; }
      else { const f = 2000 + Math.random() * 1600, n = 2 + Math.floor(Math.random() * 2); for (let i = 0; i < n; i++) this.tone(f * (1 + i * 0.05), f * 1.28, 0.08, 'sine', dusk > 0.3 ? 0.016 : 0.02, at + i * 0.13); this.next += 1.8 + Math.random() * 3.2; } } },
  thud() { const c = this.ctx; if (!this.on || !c || c.state !== 'running') return; this.tone(110, 50, 0.18, 'sine', 0.1, c.currentTime + 0.01); },
  muffle(on) { if (!this.lp || !this.ctx) return; this.muffled = on; const t = this.ctx.currentTime; try { this.lp.frequency.setTargetAtTime(on ? 360 : 12000, t, 0.18); if (this.out) this.out.gain.setTargetAtTime(on ? 0.26 : 0.4, t, 0.18); } catch {} },
};
