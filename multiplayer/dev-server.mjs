#!/usr/bin/env node
/**
 * Local WebSocket server that speaks the exact same protocol as the
 * Cloudflare Worker (room cap, shard roll, validation, rate limits).
 *
 *   node multiplayer/dev-server.mjs
 *   # listens on ws://127.0.0.1:8788/ws
 *
 * Does not talk to Cloudflare. For a local run of the Worker itself,
 * see README (`npx wrangler dev` in this folder).
 */
import { createServer } from "node:http";
import { WebSocketServer, WebSocket } from "ws";
import {
  MAX_ROOM,
  MAX_MSG,
  MAX_ROOMS,
  parseMsg,
  takeToken,
  welcome,
  joinMsg,
  posMsg,
  leaveMsg,
  countMsg,
  fullMsg,
} from "./protocol.js";

const HOST = process.env.MP_HOST || "127.0.0.1";
const PORT = Number(process.env.MP_PORT || 8788);

const rooms = new Map(); // name -> Set<ws>
let seq = 0;

function roomOf(name) {
  if (!rooms.has(name)) rooms.set(name, new Set());
  return rooms.get(name);
}

function occupancy(name) {
  const set = rooms.get(name);
  if (!set) return 0;
  let n = 0;
  for (const ws of set) if (ws.readyState === WebSocket.OPEN) n++;
  return n;
}

function pickRoom(preferred = 0) {
  let start = Number(preferred) || 0;
  if (!Number.isInteger(start) || start < 0 || start >= MAX_ROOMS) start = 0;
  for (let i = 0; i < MAX_ROOMS; i++) {
    const r = (start + i) % MAX_ROOMS;
    const name = `garden-${r}`;
    if (occupancy(name) < MAX_ROOM) return name;
  }
  return null;
}

function broadcast(room, except, payload) {
  const set = rooms.get(room);
  if (!set) return;
  for (const ws of set) {
    if (ws === except) continue;
    if (ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(payload);
      } catch {
        /* closed */
      }
    }
  }
}

function leave(ws) {
  const att = ws.att;
  if (!att?.room) return;
  const set = rooms.get(att.room);
  if (set) set.delete(ws);
  if (att.hello && att.sid) broadcast(att.room, ws, leaveMsg(att.sid));
  broadcast(att.room, null, countMsg(occupancy(att.room)));
  att.hello = false;
}

const http = createServer((req, res) => {
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  res.setHeader("access-control-allow-origin", "*");
  if (path === "/cap") {
    let room = Number(url.searchParams.get("r") || 0);
    if (!Number.isInteger(room) || room < 0) room = 0;
    const name = `garden-${room}`;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ n: occupancy(name), max: MAX_ROOM, room: name }));
    return;
  }
  if (path === "/stats") {
    const out = [];
    for (let r = 0; r < MAX_ROOMS; r++) {
      const name = `garden-${r}`;
      const n = occupancy(name);
      if (n) out.push({ room: name, n });
    }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ rooms: out, port: PORT }));
    return;
  }
  res.setHeader("content-type", "text/plain; charset=utf-8");
  res.end("Pocket World multiplayer (local dev). Connect with WebSocket at /ws\n");
});

const wss = new WebSocketServer({
  noServer: true,
  maxPayload: MAX_MSG,
});

http.on("upgrade", (req, socket, head) => {
  const url = new URL(req.url || "/", `http://${HOST}:${PORT}`);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path !== "/ws" && path !== "/") {
    socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    socket.destroy();
    return;
  }
  const name = pickRoom(url.searchParams.get("r") || 0);
  if (!name) {
    socket.write(
      "HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n" +
        fullMsg("garden-full"),
    );
    socket.destroy();
    return;
  }
  req._room = name;
  wss.handleUpgrade(req, socket, head, (ws) => {
    wss.emit("connection", ws, req);
  });
});

wss.on("connection", (ws, req) => {
  const room = req._room || pickRoom(0);
  if (!room) {
    try {
      ws.close(1013, "full");
    } catch {
      /* closed */
    }
    return;
  }
  seq += 1;
  ws.att = {
    sid: `s${seq.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    id: 0,
    hello: false,
    last: 0,
    tokens: 8,
    window: Date.now(),
    pos: null,
    room,
  };
  roomOf(room).add(ws);

  ws.on("message", (raw, isBinary) => {
    const att = ws.att;
    if (isBinary) {
      const len = raw?.length ?? raw?.byteLength ?? 0;
      if (len > MAX_MSG) {
        try {
          ws.close(1009, "too big");
        } catch {
          /* closed */
        }
        return;
      }
    }
    if (!takeToken(att)) return;
    const msg = parseMsg(raw);
    if (!msg) return;
    if (msg.t === "_oversize") {
      try {
        ws.close(1009, "too big");
      } catch {
        /* closed */
      }
      return;
    }
    if (msg.t === "hello") {
      att.id = msg.i;
      att.hello = true;
      try {
        ws.send(welcome(att.sid, att.room, occupancy(att.room)));
      } catch {
        return;
      }
      for (const p of roomOf(att.room)) {
        if (p === ws || p.readyState !== WebSocket.OPEN) continue;
        const a = p.att;
        if (!a?.hello) continue;
        try {
          ws.send(joinMsg(a.sid, a.id, a.pos));
        } catch {
          /* skip */
        }
      }
      broadcast(att.room, ws, joinMsg(att.sid, att.id, att.pos));
      broadcast(att.room, null, countMsg(occupancy(att.room)));
      return;
    }
    if (msg.t === "pos") {
      if (!att.hello) return;
      att.pos = { x: msg.x, z: msg.z, y: msg.y, w: msg.w, k: msg.k };
      att.last = Date.now();
      broadcast(att.room, ws, posMsg(att.sid, att.id, att.pos));
      return;
    }
    if (msg.t === "bye") {
      try {
        ws.close(1000, "bye");
      } catch {
        /* closed */
      }
    }
  });

  ws.on("close", () => leave(ws));
  ws.on("error", () => {
    try {
      ws.close();
    } catch {
      /* closed */
    }
  });
});

http.on("error", (err) => {
  console.error("[mp] listen failed:", err.message);
  process.exit(1);
});

http.listen(PORT, HOST, () => {
  console.log(`[mp] local dev server ws://${HOST}:${PORT}/ws  (HTTP stats at /stats)`);
});
