/**
 * Shared Pocket World multiplayer protocol.
 * Used by the Cloudflare Worker, the local Node dev server, and the sim.
 * Compact JSON. Unknown fields are ignored. The server never trusts the
 * client for anything but a cosmetic position + Pocket id.
 */

export const MAX_ROOM = 60;
export const MAX_MSG = 512;
export const MAX_RATE = 8; // incoming messages / second / connection (drop excess)
export const SEND_HZ = 5; // client target when moving
export const STALE_MS = 10000;
export const VISIBLE_CAP = 28;
export const MAX_ROOMS = 8;
export const MAX_ID = 2500;
export const MIN_ID = 1;

/** Generous garden bounds — slightly wider than the planted layout. */
export const BOUNDS = {
  minX: -160,
  maxX: 160,
  minZ: -160,
  maxZ: 160,
  minY: -10,
  maxY: 24,
};

/** k: 0 walk, 1 fly, 2 burrow, 3 sit */
export const STATE = { walk: 0, fly: 1, burrow: 2, sit: 3 };

export function clamp(n, a, b) {
  n = Number(n);
  if (!Number.isFinite(n)) return a;
  return n < a ? a : n > b ? b : n;
}

export function wrapYaw(w) {
  w = Number(w);
  if (!Number.isFinite(w)) return 0;
  w = ((w + Math.PI) % (Math.PI * 2) + Math.PI * 2) % (Math.PI * 2) - Math.PI;
  return w;
}

export function sanitiseId(id) {
  const n = typeof id === "number" ? id : Number(id);
  if (!Number.isInteger(n) || n < MIN_ID || n > MAX_ID) return 0;
  return n;
}

export function sanitiseState(k) {
  const n = typeof k === "number" ? k : Number(k);
  if (!Number.isInteger(n) || n < 0 || n > 3) return 0;
  return n;
}

/**
 * Parse a raw WebSocket frame. Returns a validated message or null
 * (drop / ignore). Never throws.
 */
export function parseMsg(raw) {
  if (raw == null) return null;
  if (typeof raw !== "string") {
    if (raw instanceof ArrayBuffer) {
      if (raw.byteLength > MAX_MSG) return { t: "_oversize", bytes: raw.byteLength };
      try {
        raw = new TextDecoder().decode(raw);
      } catch {
        return null;
      }
    } else if (typeof Buffer !== "undefined" && Buffer.isBuffer(raw)) {
      if (raw.length > MAX_MSG) return { t: "_oversize", bytes: raw.length };
      raw = raw.toString("utf8");
    } else if (ArrayBuffer.isView(raw)) {
      if (raw.byteLength > MAX_MSG) return { t: "_oversize", bytes: raw.byteLength };
      try {
        raw = new TextDecoder().decode(raw);
      } catch {
        return null;
      }
    } else {
      return null;
    }
  }
  if (typeof raw !== "string") return null;
  if (raw.length > MAX_MSG) return { t: "_oversize", bytes: raw.length };
  let o;
  try {
    o = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const t = o.t;
  if (t === "hello" || t === "h") {
    const id = sanitiseId(o.i ?? o.id);
    if (!id) return null;
    return { t: "hello", i: id };
  }
  if (t === "pos" || t === "p") {
    return {
      t: "pos",
      x: +clamp(o.x, BOUNDS.minX, BOUNDS.maxX).toFixed(3),
      z: +clamp(o.z, BOUNDS.minZ, BOUNDS.maxZ).toFixed(3),
      y: +clamp(o.y ?? 0, BOUNDS.minY, BOUNDS.maxY).toFixed(3),
      w: +wrapYaw(o.w ?? o.yaw ?? 0).toFixed(3),
      k: sanitiseState(o.k ?? o.st ?? 0),
    };
  }
  if (t === "bye" || t === "b") return { t: "bye" };
  return null;
}

export function encode(obj) {
  return JSON.stringify(obj);
}

export function welcome(sid, room, n) {
  return encode({ t: "welcome", s: sid, r: room, n });
}

export function joinMsg(sid, id, pos) {
  const m = { t: "join", s: sid, i: id };
  if (pos) {
    m.x = pos.x;
    m.z = pos.z;
    m.y = pos.y;
    m.w = pos.w;
    m.k = pos.k;
  }
  return encode(m);
}

export function posMsg(sid, id, pos) {
  return encode({ t: "pos", s: sid, i: id, x: pos.x, z: pos.z, y: pos.y, w: pos.w, k: pos.k });
}

export function leaveMsg(sid) {
  return encode({ t: "leave", s: sid });
}

export function countMsg(n) {
  return encode({ t: "count", n });
}

export function fullMsg(room) {
  return encode({ t: "full", r: room });
}

export function errMsg(code) {
  return encode({ t: "err", c: String(code).slice(0, 32) });
}

/** Token-bucket rate limiter stored on per-connection attachment. */
export function takeToken(att, now = Date.now()) {
  if (!att.window || now - att.window >= 1000) {
    att.window = now;
    att.tokens = MAX_RATE;
  }
  att.tokens -= 1;
  return att.tokens >= 0;
}
