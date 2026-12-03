/**
 * Pocket World multiplayer — Cloudflare Worker + one Durable Object class.
 * SQLite-backed free tier, WebSocket Hibernation, serializeAttachment for
 * per-connection state. Do not deploy this until Shreyas approves a
 * Cloudflare login. See README.md for free-plan steps and limits.
 */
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
  errMsg,
} from "./protocol.js";

export class GardenRoom {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  roomName(url) {
    const r = Number(new URL(url).searchParams.get("r") || 0);
    return Number.isInteger(r) && r >= 0 ? `garden-${r}` : "garden-0";
  }

  sockets() {
    return this.state.getWebSockets() || [];
  }

  broadcast(except, payload) {
    const list = this.sockets();
    for (const ws of list) {
      if (ws === except) continue;
      try {
        if (ws.readyState === 1) ws.send(payload);
      } catch {
        /* closed mid-loop */
      }
    }
  }

  occupancy() {
    return this.sockets().filter((ws) => {
      try {
        return ws.readyState === 1;
      } catch {
        return false;
      }
    }).length;
  }

  async fetch(req) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    if (path === "/cap" || path.endsWith("/cap")) {
      return Response.json({ n: this.occupancy(), max: MAX_ROOM, room: this.roomName(req.url) });
    }
    if (req.headers.get("Upgrade") !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }
    if (this.occupancy() >= MAX_ROOM) {
      return new Response(fullMsg(this.roomName(req.url)), {
        status: 409,
        headers: { "content-type": "application/json" },
      });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    this.state.acceptWebSocket(server);
    const sid = crypto.randomUUID().slice(0, 8);
    server.serializeAttachment({
      sid,
      id: 0,
      hello: false,
      last: 0,
      tokens: 8,
      window: Date.now(),
      pos: null,
      room: this.roomName(req.url),
    });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== "string") {
      const len = raw?.byteLength ?? raw?.length ?? 0;
      if (len > MAX_MSG) {
        try {
          ws.close(1009, "too big");
        } catch {
          /* already closed */
        }
        return;
      }
    } else if (raw.length > MAX_MSG) {
      try {
        ws.close(1009, "too big");
      } catch {
        /* already closed */
      }
      return;
    }

    const att = ws.deserializeAttachment() || {};
    if (!takeToken(att)) {
      ws.serializeAttachment(att);
      return;
    }
    const msg = parseMsg(raw);
    if (!msg) {
      ws.serializeAttachment(att);
      return;
    }
    if (msg.t === "_oversize") {
      ws.serializeAttachment(att);
      try {
        ws.close(1009, "too big");
      } catch {
        /* already closed */
      }
      return;
    }

    if (msg.t === "hello") {
      att.id = msg.i;
      att.hello = true;
      att.sid = att.sid || crypto.randomUUID().slice(0, 8);
      ws.serializeAttachment(att);
      const room = att.room || "garden-0";
      const peers = this.sockets();
      try {
        ws.send(welcome(att.sid, room, peers.length));
      } catch {
        return;
      }
      for (const p of peers) {
        if (p === ws) continue;
        let a;
        try {
          a = p.deserializeAttachment();
        } catch {
          continue;
        }
        if (!a?.hello || !a.sid) continue;
        try {
          ws.send(joinMsg(a.sid, a.id, a.pos));
        } catch {
          /* skip */
        }
      }
      this.broadcast(ws, joinMsg(att.sid, att.id, att.pos));
      this.broadcast(null, countMsg(this.occupancy()));
      return;
    }

    if (msg.t === "pos") {
      if (!att.hello) {
        ws.serializeAttachment(att);
        return;
      }
      att.pos = { x: msg.x, z: msg.z, y: msg.y, w: msg.w, k: msg.k };
      att.last = Date.now();
      ws.serializeAttachment(att);
      this.broadcast(ws, posMsg(att.sid, att.id, att.pos));
      return;
    }

    if (msg.t === "bye") {
      ws.serializeAttachment(att);
      try {
        ws.close(1000, "bye");
      } catch {
        /* already closed */
      }
      return;
    }

    ws.serializeAttachment(att);
  }

  async webSocketClose(ws) {
    let att = {};
    try {
      att = ws.deserializeAttachment() || {};
    } catch {
      att = {};
    }
    if (att.sid && att.hello) this.broadcast(ws, leaveMsg(att.sid));
    this.broadcast(null, countMsg(Math.max(0, this.occupancy())));
    try {
      ws.close(1000, "bye");
    } catch {
      /* already closed */
    }
  }

  async webSocketError(ws) {
    return this.webSocketClose(ws);
  }
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const path = url.pathname.replace(/\/+$/, "") || "/";
    const upgrade = req.headers.get("Upgrade") === "websocket";

    if (!upgrade) {
      if (path === "/cap") {
        let room = Number(url.searchParams.get("r") || 0);
        if (!Number.isInteger(room) || room < 0 || room >= MAX_ROOMS) room = 0;
        const id = env.ROOM.idFromName(`garden-${room}`);
        return env.ROOM.get(id).fetch(new Request(new URL(`https://room/cap?r=${room}`)));
      }
      return new Response("Pocket World multiplayer. Connect with WebSocket at /ws\n", {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    }

    if (path !== "/ws" && path !== "/") {
      return new Response("not found", { status: 404 });
    }

    let start = Number(url.searchParams.get("r") || 0);
    if (!Number.isInteger(start) || start < 0 || start >= MAX_ROOMS) start = 0;

    for (let i = 0; i < MAX_ROOMS; i++) {
      const r = (start + i) % MAX_ROOMS;
      const id = env.ROOM.idFromName(`garden-${r}`);
      const stub = env.ROOM.get(id);
      try {
        const cap = await stub.fetch(new Request(new URL(`https://room/cap?r=${r}`)));
        const body = await cap.json();
        if ((body.n || 0) >= (body.max || MAX_ROOM)) continue;
        const dest = new URL(`https://room/ws?r=${r}`);
        return stub.fetch(new Request(dest, req));
      } catch {
        continue;
      }
    }

    return new Response(fullMsg("garden-full"), {
      status: 503,
      headers: { "content-type": "application/json" },
    });
  },
};
