// Pocket World multiplayer client. Lazy-loaded only when the visitor opts in.
// Talks solely to the configured WebSocket URL. No other network, no chat,
// no accounts. Tags are “roaming as #N” and are not verified.
import * as THREE from './vendor/three.module.min.js';
import { stateOf, styleFor } from './world-data.js';
const SCALE = { seed: 0.05, plant: 0.064, reveal: 0.048 };

const SEND_HZ = 5;
const HEARTBEAT_MS = 4500;
const INTERP_DELAY = 0.12; // render 120ms in the past for smooth in-between
const STALE_MS = 10000;
const DROP_MS = 15000;
const VISIBLE_CAP = 28;
const MAX_BUF = 8;
const EPS_POS = 0.035;
const EPS_YAW = 0.04;
const TINT = { seed: [1, 1, 1], healthy: [1.06, 1.08, 0.98], fading: [1, 0.8, 0.5], wilting: [0.7, 0.4, 0.25], withered: [0.46, 0.35, 0.27], spirit: [1.08, 1.06, 1.18] };

let host = null;
let ws = null;
let peers = new Map(); // sid -> remote
let tagsEl = null;
let status = 'off';
let count = 0;
let room = '';
let selfSid = '';
let hidden = false;
let closing = false;
let tries = 0;
let reconT = 0;
let lastSend = 0;
let lastSent = null;
let want = false;
let _proj = null;
let _sendAcc = 0;
let socketsOpened = 0;
let socketsClosed = 0;

const ease = (t) => (t < 0 ? 0 : t > 1 ? 1 : t * t * (3 - 2 * t));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, k) => a + (b - a) * k;
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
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
function lerpAng(a, b, k) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
}
function hermite(p0, v0, p1, v1, t) {
  const t2 = t * t, t3 = t2 * t;
  return (2 * t3 - 3 * t2 + 1) * p0 + (t3 - 2 * t2 + t) * v0 + (-2 * t3 + 3 * t2) * p1 + (t3 - t2) * v1;
}

function setStatus(st, n) {
  if (st) status = st;
  if (n != null && Number.isFinite(n)) count = n;
  host?.onStatus?.(status, count, room);
}

function clearPeers() {
  for (const p of peers.values()) destroyPeer(p, true);
  peers.clear();
  if (tagsEl) tagsEl.innerHTML = '';
}

function destroyPeer(p, immediate) {
  if (!p) return;
  if (!immediate && p.fade > 0.05) {
    p.leaving = true;
    return;
  }
  try { p.tag?.remove(); } catch {}
  try {
    if (p.root) {
      host.W.scene.remove(p.root);
      p.dispose?.();
    }
  } catch {}
  peers.delete(p.sid);
}

function makeRemote(id) {
  const W = host.W;
  const THREE = host.THREE;
  const byId = host.byId;
  const p = typeof byId === 'function' ? byId(id) : null;
  const root = new THREE.Group();
  const face = new THREE.Group();
  const body = new THREE.Group();
  root.add(face);
  face.add(body);
  const disp = [];
  let mesh, h = 1.2;
  const style = p ? styleFor(p, host.traitNames?.() || []) : { mode: 'walk', key: 'idle', speed: 1, glow: 0 };
  const order = p ? (p.seg === 'reveal' ? ['reveal', 'plant', 'seed'] : p.seg === 'plant' ? ['plant', 'seed'] : ['seed', 'plant']) : [];
  let at = null, cell = null, sg = null;
  if (p) for (const s of order) {
    const cand = W.atl?.[s], c = cand?.sg?.cells?.[p.i];
    if (c && c[2] > 0 && c[3] > 0) { at = cand; cell = c; sg = cand.sg; break; }
  }
  if (p && cell && at) {
    const [x, y, cw, ch] = cell, night = W.night && cell[5], t = (night ? at.n : at.d).clone();
    t.colorSpace = THREE.SRGBColorSpace;
    t.offset.set((x + 0.02) / sg.w, 1 - (y + ch - 0.02) / sg.h);
    t.repeat.set((cw - 0.04) / sg.w, (ch - 0.04) / sg.h);
    t.needsUpdate = true;
    disp.push(t);
    const k = SCALE[p.seg] * (p.seg === 'reveal' ? 1.25 : 1.3);
    h = ch * k;
    const g = new THREE.PlaneGeometry(1, 1);
    g.translate(0, 0.5, 0);
    const tint = TINT[stateOf(p).k] || [1, 1, 1];
    const mat = withProx(new THREE.MeshBasicMaterial({
      map: t,
      alphaTest: 0.5,
      side: THREE.DoubleSide,
      color: new THREE.Color().setRGB(tint[0], tint[1], tint[2]),
      transparent: true,
    }));
    disp.push(g, mat);
    mesh = new THREE.Mesh(g, mat);
    mesh.scale.set(cw * k, h, 1);
  } else {
    const col = p?.seg === 'reveal' ? 0xe6e2ff : p?.seg === 'plant' ? 0x6cc04a : 0x9a6a3e;
    const g = new THREE.ConeGeometry(p?.seg === 'seed' ? 0.28 : 0.42, p?.seg === 'seed' ? 0.5 : 0.85, 5);
    const mat = withProx(new THREE.MeshLambertMaterial({ color: col, flatShading: true, transparent: true }));
    disp.push(g, mat);
    mesh = new THREE.Mesh(g, mat);
    mesh.position.y = (p?.seg === 'seed' ? 0.5 : 0.85) * 0.5;
    h = p?.seg === 'seed' ? 0.7 : 1.0;
  }
  const pivotC = style.mode === 'float' || style.key === 'roll' || style.key === 'tumble';
  if (pivotC) mesh.position.y -= h / 2;
  body.add(mesh);
  let glow = null;
  if (style.mode === 'float' && W.glowTex) {
    const gm = new THREE.SpriteMaterial({
      map: W.glowTex,
      color: new THREE.Color(style.trail || '#cfd6ff'),
      transparent: true,
      opacity: 0.4,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });
    glow = new THREE.Sprite(gm);
    glow.scale.set(h * 1.5, h * 1.5, 1);
    glow.renderOrder = 2;
    body.add(glow);
    disp.push(gm);
  }
  if (W.shadowTex) {
    const shM = new THREE.MeshBasicMaterial({ map: W.shadowTex, transparent: true, depthWrite: false, opacity: 0.85 });
    const shG = new THREE.PlaneGeometry(1.3, 1.1).rotateX(-Math.PI / 2);
    const sh = new THREE.Mesh(shG, shM);
    sh.position.y = 0.14;
    sh.renderOrder = 1;
    root.add(sh);
    disp.push(shM, shG);
  }
  root.scale.setScalar(0.001);
  W.scene.add(root);
  return {
    root, face, body, mesh, h, style, glow, p, pivotC,
    dispose: () => disp.forEach((d) => d.dispose?.()),
  };
}

function accent(p) {
  if (!p) return 'var(--mp-seed, #8d6a45)';
  if (p.seg === 'reveal') return '#8e8ad4';
  if (p.seg === 'plant') return '#4d8a3e';
  return '#8d6a45';
}

function ensureTag(peer) {
  if (!tagsEl || peer.tag) return;
  const el = document.createElement('div');
  el.className = 'wd-mp-tag';
  el.dataset.sid = peer.sid;
  el.innerHTML = `<i class="wd-mp-acc"></i><b>#${peer.id}</b>`;
  el.title = `Roaming as #${peer.id} (unverified)`;
  el.style.setProperty('--mp-acc', accent(peer.meshObj?.p));
  el.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (peer.id) host.openCard?.(peer.id);
  });
  tagsEl.appendChild(el);
  peer.tag = el;
}

function applyId(peer, id) {
  if (!id || peer.id === id) return;
  peer.id = id;
  const old = peer.meshObj;
  peer.meshObj = makeRemote(id);
  if (old) {
    try { host.W.scene.remove(old.root); old.dispose(); } catch {}
  }
  if (peer.tag) {
    peer.tag.querySelector('b').textContent = `#${id}`;
    peer.tag.title = `Roaming as #${id} (unverified)`;
    peer.tag.style.setProperty('--mp-acc', accent(peer.meshObj.p));
  }
}

function upsertPeer(sid, id, pos) {
  if (!sid || sid === selfSid) return;
  let peer = peers.get(sid);
  if (!peer) {
    peer = {
      sid,
      id: 0,
      meshObj: null,
      tag: null,
      buf: [],
      x: pos?.x ?? 0,
      z: pos?.z ?? 0,
      y: pos?.y ?? 0,
      w: pos?.w ?? 0,
      k: pos?.k ?? 0,
      vx: 0,
      vz: 0,
      vy: 0,
      last: performance.now(),
      fade: 0,
      leaving: false,
      shown: false,
      stale: false,
    };
    peers.set(sid, peer);
    if (id) applyId(peer, id);
    else peer.meshObj = makeRemote(0);
  } else if (id && id !== peer.id) {
    applyId(peer, id);
  }
  if (pos && Number.isFinite(pos.x)) {
    const now = performance.now() / 1000;
    const last = peer.buf[peer.buf.length - 1];
    const dt = last ? Math.max(0.016, now - last.t) : 0.2;
    const snap = {
      t: now,
      x: pos.x,
      z: pos.z,
      y: pos.y ?? 0,
      w: pos.w ?? 0,
      k: pos.k ?? 0,
      vx: last ? (pos.x - last.x) / dt : 0,
      vz: last ? (pos.z - last.z) / dt : 0,
      vy: last ? ((pos.y ?? 0) - last.y) / dt : 0,
    };
    peer.buf.push(snap);
    if (peer.buf.length > MAX_BUF) peer.buf.shift();
    if (!peer.shown) {
      peer.x = snap.x;
      peer.z = snap.z;
      peer.y = snap.y;
      peer.w = snap.w;
    }
    peer.k = snap.k;
    peer.last = performance.now();
    peer.stale = false;
    peer.leaving = false;
  }
  return peer;
}

function sample(peer, renderT) {
  const buf = peer.buf;
  if (!buf.length) return null;
  if (host.reduce?.()) {
    const s = buf[buf.length - 1];
    return { x: s.x, z: s.z, y: s.y, w: s.w, k: s.k, extrap: false };
  }
  if (buf.length === 1) {
    const s = buf[0];
    const age = renderT - s.t;
    if (age > 0 && age < 0.4) {
      const damp = 1 - age / 0.4;
      return {
        x: s.x + s.vx * age * damp,
        z: s.z + s.vz * age * damp,
        y: s.y + s.vy * age * damp,
        w: s.w,
        k: s.k,
        extrap: true,
      };
    }
    return { x: s.x, z: s.z, y: s.y, w: s.w, k: s.k, extrap: false };
  }
  let i = buf.length - 1;
  while (i > 0 && buf[i].t > renderT) i--;
  const a = buf[i], b = buf[i + 1];
  if (!b) {
    const age = renderT - a.t;
    if (age > 0 && age < 0.45) {
      const damp = Math.exp(-age * 3.2);
      return {
        x: a.x + a.vx * age * damp,
        z: a.z + a.vz * age * damp,
        y: a.y + a.vy * age * damp,
        w: a.w,
        k: a.k,
        extrap: true,
      };
    }
    return { x: a.x, z: a.z, y: a.y, w: a.w, k: a.k, extrap: false };
  }
  const span = Math.max(1e-4, b.t - a.t);
  const t = clamp((renderT - a.t) / span, 0, 1);
  return {
    x: hermite(a.x, a.vx * span, b.x, b.vx * span, t),
    z: hermite(a.z, a.vz * span, b.z, b.vz * span, t),
    y: hermite(a.y, a.vy * span, b.y, b.vy * span, t),
    w: lerpAng(a.w, b.w, t),
    k: t < 0.5 ? a.k : b.k,
    extrap: false,
  };
}

function project(x, y, z) {
  const W = host.W;
  if (!_proj) _proj = new THREE.Vector3();
  _proj.set(x, y, z).project(W.camera);
  if (_proj.z > 1 || _proj.z < -1) return null;
  return {
    x: (_proj.x * 0.5 + 0.5) * W.size.w,
    y: (-_proj.y * 0.5 + 0.5) * W.size.h,
    z: _proj.z,
  };
}

function poseNow() {
  const W = host.W, pl = W.player;
  if (!pl || !W.pid) return null;
  const k = W.sit ? 3 : (host.burrowing?.() ? 2 : (pl.style?.mode === 'float' ? 1 : 0));
  return {
    x: +W.pos.x.toFixed(3),
    z: +W.pos.y.toFixed(3),
    y: +(pl.body?.position.y || 0).toFixed(3),
    w: +W.yaw.toFixed(3),
    k,
    i: W.pid,
  };
}

function yawDelta(a, b) {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}
function changed(a, b) {
  if (!a || !b) return true;
  return Math.abs(a.x - b.x) > EPS_POS || Math.abs(a.z - b.z) > EPS_POS || Math.abs(a.y - b.y) > EPS_POS
    || yawDelta(a.w, b.w) > EPS_YAW || a.k !== b.k || a.i !== b.i;
}

function sendPose(force) {
  if (!ws || ws.readyState !== 1 || hidden || closing) return;
  const pose = poseNow();
  if (!pose) return;
  const now = performance.now();
  if (!force && lastSent && !changed(lastSent, pose) && now - lastSend < HEARTBEAT_MS) return;
  if (!force && now - lastSend < 1000 / SEND_HZ - 4) return;
  try {
    ws.send(JSON.stringify({ t: 'pos', x: pose.x, z: pose.z, y: pose.y, w: pose.w, k: pose.k }));
    lastSend = now;
    lastSent = pose;
  } catch { /* drop */ }
}

function handle(raw) {
  let o;
  try { o = JSON.parse(raw); } catch { return; }
  if (!o || typeof o !== 'object' || Array.isArray(o)) return;
  const t = o.t;
  if (t === 'welcome') {
    selfSid = String(o.s || '');
    room = String(o.r || '');
    setStatus('on', Number(o.n) || peers.size + 1);
    sendPose(true);
    return;
  }
  if (t === 'join') {
    const sid = String(o.s || '');
    const id = Number(o.i) || 0;
    const pos = (o.x != null) ? { x: +o.x, z: +o.z, y: +o.y || 0, w: +o.w || 0, k: +o.k || 0 } : null;
    upsertPeer(sid, id, pos);
    setStatus('on', count);
    return;
  }
  if (t === 'pos') {
    const sid = String(o.s || '');
    upsertPeer(sid, Number(o.i) || 0, { x: +o.x, z: +o.z, y: +o.y || 0, w: +o.w || 0, k: +o.k || 0 });
    return;
  }
  if (t === 'leave') {
    const p = peers.get(String(o.s || ''));
    if (p) { p.leaving = true; }
    return;
  }
  if (t === 'count') {
    setStatus(status === 'off' ? 'on' : status, Number(o.n) || 0);
    return;
  }
  if (t === 'full') {
    setStatus('off', 0);
    host.toast?.('The garden room is full right now. Try again in a moment.');
  }
}

function connect() {
  if (closing || !want || !host?.url) return;
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
  setStatus('wait');
  let sock;
  try {
    sock = new WebSocket(host.url);
  } catch {
    scheduleReconnect();
    return;
  }
  ws = sock;
  socketsOpened++;
  sock.addEventListener('open', () => {
    if (ws !== sock || closing) return;
    tries = 0;
    const id = host.W?.pid;
    if (!id) { detach(); return; }
    try { sock.send(JSON.stringify({ t: 'hello', i: id })); } catch {}
    setStatus('on');
    lastSend = 0;
    lastSent = null;
  });
  sock.addEventListener('message', (ev) => {
    if (ws !== sock) return;
    handle(typeof ev.data === 'string' ? ev.data : '');
  });
  sock.addEventListener('close', () => {
    socketsClosed++;
    if (ws === sock) ws = null;
    clearPeers();
    if (!closing && want) scheduleReconnect();
    else setStatus(want ? 'wait' : 'off');
  });
  sock.addEventListener('error', () => {
    try { sock.close(); } catch {}
  });
}

function scheduleReconnect() {
  if (closing || !want) return;
  setStatus('wait');
  tries += 1;
  const base = Math.min(12000, 500 * (2 ** Math.min(tries, 6)));
  const jitter = Math.random() * 400;
  clearTimeout(reconT);
  reconT = setTimeout(() => { if (!closing && want) connect(); }, base + jitter);
}

export function attach(api) {
  detach();
  host = api;
  host.THREE = host.THREE || THREE;
  want = true;
  closing = false;
  hidden = !!api.hidden;
  tries = 0;
  tagsEl = api.tagsEl || api.W?.root?.querySelector('.wd-mp-tags');
  if (!host.url) {
    setStatus('off', 0);
    return { status: () => ({ status, count, room }), detach, tick, setHidden, debug };
  }
  connect();
  return { status: () => ({ status, count, room, peers: peers.size }), detach, tick, setHidden, debug };
}

export function detach() {
  want = false;
  closing = true;
  clearTimeout(reconT);
  reconT = 0;
  if (ws) {
    try { if (ws.readyState === 1) ws.send(JSON.stringify({ t: 'bye' })); } catch {}
    try { ws.close(1000, 'bye'); } catch {}
    ws = null;
    socketsClosed++;
  }
  clearPeers();
  selfSid = '';
  room = '';
  lastSent = null;
  setStatus('off', 0);
  host = host; // keep toast/onStatus? after detach world.js may still want chrome
  closing = false;
}

export function setHidden(on) {
  hidden = !!on;
  if (!hidden && want && ws && ws.readyState === 1) sendPose(true);
  if (!hidden && want && (!ws || ws.readyState > 1)) connect();
}

export function tick(dt) {
  if (!host?.W || !want) return;
  _sendAcc += dt;
  if (!hidden && _sendAcc >= 1 / SEND_HZ) {
    _sendAcc = 0;
    sendPose(false);
  }
  const W = host.W;
  const now = performance.now();
  const renderT = now / 1000 - (host.reduce?.() ? 0 : INTERP_DELAY);
  const meX = W.pos.x, meZ = W.pos.y;
  const ranked = [];
  for (const peer of peers.values()) {
    const age = now - peer.last;
    if (peer.leaving || age > STALE_MS) {
      peer.stale = true;
      peer.fade = Math.max(0, peer.fade - dt * 2.6);
      if (age > DROP_MS || (peer.leaving && peer.fade <= 0.02)) {
        destroyPeer(peer, true);
        continue;
      }
    } else {
      peer.fade = Math.min(1, (peer.fade || 0.12) + dt * 3.6);
    }
    const s = sample(peer, renderT);
    if (s) {
      const follow = host.reduce?.() ? 1 : 1 - Math.exp(-18 * dt);
      peer.x = lerp(peer.x, s.x, follow);
      peer.z = lerp(peer.z, s.z, follow);
      peer.y = lerp(peer.y, s.y, follow);
      peer.w = lerpAng(peer.w, s.w, follow);
      peer.k = s.k;
    }
    ranked.push({ peer, d: (peer.x - meX) ** 2 + (peer.z - meZ) ** 2 });
  }
  ranked.sort((a, b) => a.d - b.d);
  const cap = VISIBLE_CAP;
  for (let i = 0; i < ranked.length; i++) {
    const { peer } = ranked[i];
    const show = i < cap && peer.fade > 0.02;
    const mo = peer.meshObj;
    if (!mo?.root) continue;
    mo.root.visible = show;
    if (!show) {
      if (peer.tag) peer.tag.style.opacity = '0';
      continue;
    }
    peer.shown = true;
    const groundY = 0;
    const bodyY = peer.y;
    mo.root.position.set(peer.x, groundY, peer.z);
    mo.face.rotation.y = peer.w;
    mo.body.position.y = bodyY;
    const pop = host.reduce?.() ? peer.fade : ease(peer.fade);
    mo.root.scale.setScalar(Math.max(0.001, pop));
    const cam = W.camera?.position;
    const camDist = cam ? Math.hypot(peer.x - cam.x, (bodyY + mo.h * 0.45) - cam.y, peer.z - cam.z) : 99;
    const prox = camDist >= 3.35 ? 1 : camDist <= 0.95 ? 0 : smooth(0.95, 3.35, camDist);
    if (mo.mesh?.material?.userData?.uProx) mo.mesh.material.userData.uProx.value = prox;
    if (mo.mesh?.material) {
      const bur = peer.k === 2;
      mo.mesh.material.opacity = (bur ? 0.7 : 1) * pop;
      if (mo.mesh.material.transparent === false && (bur || pop < 1)) mo.mesh.material.transparent = true;
    }
    if (mo.glow) mo.glow.material.opacity = 0.35 * pop * prox;
    ensureTag(peer);
    if (peer.tag) {
      const headY = bodyY + mo.h * 0.95 + 0.35;
      const scr = project(peer.x, headY, peer.z);
      const dist = Math.sqrt(ranked[i].d);
      const near = dist < 1.2 || camDist < 2.8;
      const off = !scr || scr.x < -20 || scr.x > W.size.w + 20 || scr.y < 8 || scr.y > W.size.h - 8;
      if (off || near || dist > 140 || W.cine || W.root.classList.contains('photo')) {
        peer.tag.style.opacity = '0';
        peer.tag.style.pointerEvents = 'none';
      } else {
        const a = pop * clamp(1.05 - dist / 160, 0.78, 1);
        peer.tag.style.opacity = String(a);
        peer.tag.style.pointerEvents = a > 0.5 ? 'auto' : 'none';
        peer.tag.style.transform = `translate(${Math.round(scr.x)}px, ${Math.round(scr.y)}px) translate(-50%, -100%) scale(${dist > 50 ? 0.92 : 1})`;
        peer.tag.style.zIndex = String(200 - Math.round(scr.z * 100));
      }
    }
  }
}

export function drawMap(g, toMap) {
  if (!peers.size) return;
  for (const peer of peers.values()) {
    if (!peer.shown || peer.fade < 0.4 || peer.stale) continue;
    const [x, z] = toMap(peer.x, peer.z);
    g.fillStyle = `rgba(70, 120, 90, ${0.85 * peer.fade})`;
    g.beginPath();
    g.arc(x, z, 3, 0, 7);
    g.fill();
  }
}

export function debug() {
  return {
    status,
    count,
    room,
    peers: [...peers.values()].map((p) => ({ sid: p.sid, id: p.id, x: +p.x.toFixed(2), z: +p.z.toFixed(2), fade: +p.fade.toFixed(2) })),
    socketsOpened,
    socketsClosed,
    hidden,
    url: host?.url || '',
    readyState: ws ? ws.readyState : -1,
  };
}
