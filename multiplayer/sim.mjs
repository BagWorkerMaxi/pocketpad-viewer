#!/usr/bin/env node
/**
 * Protocol + load simulation against the local dev server (or wrangler dev).
 * Spawns 60–100 bot clients with random walks, then runs churn, rate-limit,
 * fuzz, oversize, reconnect, hidden-tab, and message-budget checks.
 *
 *   node multiplayer/dev-server.mjs   # in another terminal
 *   node multiplayer/sim.mjs
 */
import { WebSocket } from "ws";
import { MAX_ROOM, MAX_MSG, MAX_RATE, SEND_HZ, parseMsg } from "./protocol.js";

const WS_URL = process.env.MP_URL || "ws://127.0.0.1:8788/ws";
const BOTS = Number(process.env.MP_BOTS || 80);
const WALK_S = Number(process.env.MP_WALK || 12);

const report = {
  connectOk: 0,
  connectFail: 0,
  welcome: 0,
  rooms: {},
  sent: 0,
  recv: 0,
  posRecv: 0,
  joinRecv: 0,
  leaveRecv: 0,
  rateDropped: 0,
  rateSent: 0,
  fuzzIgnored: 0,
  oversizeClose: 0,
  reconnectOk: 0,
  hiddenSkipped: 0,
  churnJoins: 0,
  churnLeaves: 0,
  interArrival: [],
  interpGaps: [],
  errors: [],
};

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function bot(id, { walk = true } = {}) {
  return new Promise((resolve) => {
    const ws = new WebSocket(WS_URL);
    const state = {
      id,
      sid: null,
      x: (Math.random() - 0.5) * 80,
      z: (Math.random() - 0.5) * 80,
      y: 0,
      w: Math.random() * Math.PI * 2,
      k: 0,
      sent: 0,
      recv: 0,
      lastPosAt: new Map(),
      openAt: 0,
    };
    const timers = [];
    const done = (why) => {
      for (const t of timers) clearInterval(t);
      try { ws.close(); } catch {}
      resolve({ why, state });
    };
    const tmo = setTimeout(() => done("timeout"), (WALK_S + 8) * 1000);
    timers.push(tmo);

    ws.on("open", () => {
      report.connectOk++;
      state.openAt = Date.now();
      try { ws.send(JSON.stringify({ t: "hello", i: id })); } catch {}
      if (!walk) return;
      const vx = (Math.random() - 0.5) * 4;
      const vz = (Math.random() - 0.5) * 4;
      const tick = setInterval(() => {
        state.x += vx * (0.2 + Math.random() * 0.1);
        state.z += vz * (0.2 + Math.random() * 0.1);
        state.w += (Math.random() - 0.5) * 0.2;
        if (state.x > 120 || state.x < -120) state.x *= -0.4;
        if (state.z > 120 || state.z < -120) state.z *= -0.4;
        try {
          ws.send(JSON.stringify({ t: "pos", x: +state.x.toFixed(3), z: +state.z.toFixed(3), y: 0, w: +state.w.toFixed(3), k: 0 }));
          state.sent++;
          report.sent++;
        } catch {}
      }, 1000 / SEND_HZ);
      timers.push(tick);
    });
    ws.on("message", (raw) => {
      state.recv++;
      report.recv++;
      let o;
      try { o = JSON.parse(String(raw)); } catch { return; }
      if (o.t === "welcome") {
        report.welcome++;
        state.sid = o.s;
        report.rooms[o.r] = (report.rooms[o.r] || 0) + 1;
      } else if (o.t === "join") report.joinRecv++;
      else if (o.t === "leave") report.leaveRecv++;
      else if (o.t === "pos") {
        report.posRecv++;
        const now = Date.now();
        const prev = state.lastPosAt.get(o.s);
        if (prev) {
          const gap = now - prev;
          report.interArrival.push(gap);
          // Expected ~200ms at 5/s. Record deviation for smoothness budget.
          report.interpGaps.push(Math.abs(gap - 1000 / SEND_HZ));
        }
        state.lastPosAt.set(o.s, now);
      }
    });
    ws.on("error", (e) => {
      report.connectFail++;
      report.errors.push(String(e.message || e).slice(0, 80));
    });
    ws.on("close", () => {
      // resolved by done()
    });
    state._done = done;
    state._ws = ws;
  });
}

async function walkWave() {
  const n = Math.max(60, Math.min(100, BOTS));
  console.log(`\n[sim] walking ${n} bots for ${WALK_S}s against ${WS_URL}`);
  const jobs = [];
  // Stagger joins so we also measure join smoothness
  for (let i = 0; i < n; i++) {
    const id = 1 + (i % 2500);
    jobs.push(bot(id));
    if (i % 8 === 7) await sleep(40);
  }
  await sleep(WALK_S * 1000);
  // Close all
  for (const j of jobs) {
    // jobs are still pending; we need handles. Restart approach: just wait the timeouts?
  }
  return jobs;
}

// The bot() promise only resolves on timeout. Give callers the ws handle.
function spawn(id, walk = true) {
  const ws = new WebSocket(WS_URL);
  const rec = { ws, id, sent: 0, recv: 0, welcome: null, msgs: [], closed: false, closeCode: 0 };
  ws.on("open", () => {
    report.connectOk++;
    try { ws.send(JSON.stringify({ t: "hello", i: id })); rec.sent++; report.sent++; } catch {}
    rec._iv = walk
      ? setInterval(() => {
          rec.x = (rec.x ?? (Math.random() - 0.5) * 60) + (Math.random() - 0.5) * 1.4;
          rec.z = (rec.z ?? (Math.random() - 0.5) * 60) + (Math.random() - 0.5) * 1.4;
          rec.w = (rec.w ?? 0) + (Math.random() - 0.5) * 0.3;
          try {
            ws.send(JSON.stringify({ t: "pos", x: rec.x, z: rec.z, y: 0, w: rec.w, k: rec.k || 0 }));
            rec.sent++;
            report.sent++;
          } catch {}
        }, 1000 / SEND_HZ)
      : null;
  });
  ws.on("message", (raw) => {
    rec.recv++;
    report.recv++;
    let o;
    try { o = JSON.parse(String(raw)); } catch { return; }
    rec.msgs.push(o.t);
    if (o.t === "welcome") {
      report.welcome++;
      rec.welcome = o;
      report.rooms[o.r] = (report.rooms[o.r] || 0) + 1;
    } else if (o.t === "join") report.joinRecv++;
    else if (o.t === "leave") report.leaveRecv++;
    else if (o.t === "pos") {
      report.posRecv++;
      const now = Date.now();
      rec.lastPos = rec.lastPos || new Map();
      const prev = rec.lastPos.get(o.s);
      if (prev) {
        report.interArrival.push(now - prev);
        report.interpGaps.push(Math.abs(now - prev - 1000 / SEND_HZ));
      }
      rec.lastPos.set(o.s, now);
    }
  });
  ws.on("error", (e) => {
    report.connectFail++;
    report.errors.push(String(e.message || e).slice(0, 80));
  });
  ws.on("close", (code) => {
    rec.closed = true;
    rec.closeCode = code;
    if (rec._iv) clearInterval(rec._iv);
  });
  rec.close = () => {
    if (rec._iv) clearInterval(rec._iv);
    try { if (ws.readyState === 1) ws.send(JSON.stringify({ t: "bye" })); } catch {}
    try { ws.close(); } catch {}
  };
  return rec;
}

function avg(arr) {
  if (!arr.length) return 0;
  return arr.reduce((a, b) => a + b, 0) / arr.length;
}
function pct(arr, p) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))];
}

async function waitOpen(rec, ms = 3000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    if (rec.welcome) return true;
    if (rec.closed && rec.ws.readyState === 3 && !rec.welcome) return false;
    await sleep(25);
  }
  return !!rec.welcome;
}

async function main() {
  // Health check
  try {
    const u = new URL(WS_URL);
    const http = `http://${u.hostname}:${u.port || 80}/stats`;
    const r = await fetch(http);
    if (!r.ok) throw new Error("stats " + r.status);
    console.log("[sim] server stats", await r.text());
  } catch (e) {
    console.error("[sim] cannot reach the local multiplayer server at", WS_URL);
    console.error("      start it with:  node multiplayer/dev-server.mjs");
    console.error("     ", e.message);
    process.exit(1);
  }

  const n = Math.max(60, Math.min(100, BOTS));
  console.log(`\n== 1. Random walk: ${n} bots for ${WALK_S}s ==`);
  const walkers = [];
  for (let i = 0; i < n; i++) {
    walkers.push(spawn(1 + (i % 2500), true));
    if (i % 10 === 9) await sleep(30);
  }
  const opened = await Promise.all(walkers.map((w) => waitOpen(w)));
  console.log(`   welcomed ${opened.filter(Boolean).length}/${n}`);
  const tWalk0 = Date.now();
  const sent0 = report.sent;
  await sleep(WALK_S * 1000);
  const walkSecs = (Date.now() - tWalk0) / 1000;
  const sentWalk = report.sent - sent0;
  const perPlayer = sentWalk / Math.max(1, opened.filter(Boolean).length) / walkSecs;

  console.log(`\n== 2. Join/leave churn ==`);
  const churnLeaves0 = report.leaveRecv;
  const churnJoins0 = report.joinRecv;
  const churn = [];
  for (let i = 0; i < 20; i++) {
    const c = spawn(2000 + i, true);
    churn.push(c);
    await waitOpen(c, 2000);
    await sleep(80);
    c.close();
    await sleep(40);
  }
  await sleep(300);
  report.churnJoins = report.joinRecv - churnJoins0;
  report.churnLeaves = report.leaveRecv - churnLeaves0;

  console.log(`\n== 3. Rate limit (burst 40 msg/s for 1s, cap is ${MAX_RATE}/s) ==`);
  const limiter = spawn(42, false);
  await waitOpen(limiter);
  const before = report.posRecv;
  // A silent observer already exists among walkers to count delivered pos.
  // Send a burst from limiter; others should not receive more than ~MAX_RATE.
  const burstN = 40;
  for (let i = 0; i < burstN; i++) {
    try {
      limiter.ws.send(JSON.stringify({ t: "pos", x: i, z: 0, y: 0, w: 0, k: 0 }));
      report.rateSent++;
    } catch {}
  }
  await sleep(400);
  // Count how many of those burst positions a walker received from limiter.sid
  let delivered = 0;
  const sid = limiter.welcome?.s;
  if (sid) {
    for (const w of walkers) {
      if (!w.lastPos) continue;
      // not exact count — interarrival map only keeps last. Use a dedicated observer.
    }
  }
  limiter.close();

  const observer = spawn(7, false);
  await waitOpen(observer);
  const abuser = spawn(8, false);
  await waitOpen(abuser);
  let obsPos = 0;
  const orig = observer.ws.listeners("message").slice();
  observer.ws.on("message", (raw) => {
    try {
      const o = JSON.parse(String(raw));
      if (o.t === "pos" && o.s === abuser.welcome?.s) obsPos++;
    } catch {}
  });
  for (let i = 0; i < burstN; i++) {
    try { abuser.ws.send(JSON.stringify({ t: "pos", x: i * 0.1, z: 1, y: 0, w: 0, k: 0 })); report.rateSent++; } catch {}
  }
  await sleep(500);
  report.rateDropped = Math.max(0, burstN - obsPos);
  console.log(`   observer got ${obsPos} of ${burstN} burst pos (limit ${MAX_RATE}/s)`);
  observer.close();
  abuser.close();

  console.log(`\n== 4. Malformed / unknown / fuzz ==`);
  const fuzzer = spawn(99, false);
  await waitOpen(fuzzer);
  const fuzz = [
    "not-json",
    "{",
    "null",
    "[]",
    '{"t":"chat","text":"hello"}',
    '{"t":"pos","x":"nope","z":{},"y":[],"w":null,"k":9}',
    '{"t":"hello","i":-3}',
    '{"t":"hello","i":99999}',
    '{"t":"hello","i":"abc"}',
    '{"t":"pos","x":1e20,"z":-1e20,"y":999,"w":12.5,"k":1,"extra":{"nested":true}}',
    '{"t":"nope"}',
    "",
  ];
  const stillOpen = () => fuzzer.ws.readyState === 1;
  for (const m of fuzz) {
    try { fuzzer.ws.send(m); } catch {}
    await sleep(20);
    if (!stillOpen()) {
      report.errors.push("fuzz closed the socket: " + m.slice(0, 40));
      break;
    }
    report.fuzzIgnored++;
  }
  // Valid pos after fuzz should still work (wait for the rate window to refill)
  let okAfter = false;
  if (stillOpen()) {
    await sleep(1100);
    const obs2 = spawn(11, false);
    await waitOpen(obs2);
    let got = false;
    obs2.ws.on("message", (raw) => {
      try {
        const o = JSON.parse(String(raw));
        if (o.t === "pos" && o.s === fuzzer.welcome?.s) got = true;
      } catch {}
    });
    try { fuzzer.ws.send(JSON.stringify({ t: "pos", x: 3, z: 4, y: 0, w: 0, k: 0 })); } catch {}
    await sleep(300);
    okAfter = got;
    obs2.close();
  }
  console.log(`   ignored ${report.fuzzIgnored}/${fuzz.length} bad frames; socket ${stillOpen() ? "stayed up" : "died"}; valid pos after fuzz: ${okAfter}`);
  fuzzer.close();

  console.log(`\n== 5. Oversized frames (>${MAX_MSG} bytes) ==`);
  const fat = spawn(100, false);
  await waitOpen(fat);
  const huge = '{"t":"pos","x":1,"z":1,"pad":"' + "a".repeat(MAX_MSG) + '"}';
  try { fat.ws.send(huge); } catch {}
  await sleep(300);
  report.oversizeClose = fat.closed || fat.ws.readyState === 3 ? 1 : 0;
  console.log(`   oversize closed the socket: ${!!report.oversizeClose} (code ${fat.closeCode || fat.ws.readyState})`);
  fat.close();

  console.log(`\n== 6. Reconnect with backoff stand-in ==`);
  const rec = spawn(120, false);
  await waitOpen(rec);
  rec.close();
  await sleep(150);
  const rec2 = spawn(120, false);
  const recOk = await waitOpen(rec2);
  report.reconnectOk = recOk ? 1 : 0;
  console.log(`   closed then reconnected: ${recOk}`);
  rec2.close();

  console.log(`\n== 7. Hidden tab (pause sending) ==`);
  const hid = spawn(121, false);
  await waitOpen(hid);
  const obs3 = spawn(122, false);
  await waitOpen(obs3);
  let hidPos = 0;
  obs3.ws.on("message", (raw) => {
    try {
      const o = JSON.parse(String(raw));
      if (o.t === "pos" && o.s === hid.welcome?.s) hidPos++;
    } catch {}
  });
  // visible
  try { hid.ws.send(JSON.stringify({ t: "pos", x: 1, z: 1, y: 0, w: 0, k: 0 })); } catch {}
  await sleep(120);
  const afterVisible = hidPos;
  // "hidden" — send nothing for 1s
  await sleep(1000);
  report.hiddenSkipped = hidPos === afterVisible ? 1 : 0;
  console.log(`   sent 1 while visible (${afterVisible} seen), 0 while hidden (extra ${hidPos - afterVisible})`);
  hid.close();
  obs3.close();

  // Stop walkers
  for (const w of walkers) w.close();
  await sleep(200);

  const ia = report.interArrival;
  const dailyAt5 = (playerHours) => Math.round(playerHours * 3600 * SEND_HZ / 20); // billed request-equivalents
  const out = {
    url: WS_URL,
    bots: n,
    walkSeconds: +walkSecs.toFixed(2),
    welcomed: report.welcome,
    rooms: report.rooms,
    messagesSent: report.sent,
    messagesRecv: report.recv,
    posRecv: report.posRecv,
    sendHzPerPlayer: +perPlayer.toFixed(3),
    targetHz: SEND_HZ,
    interArrivalMs: ia.length
      ? { n: ia.length, avg: +avg(ia).toFixed(1), p50: +pct(ia, 0.5).toFixed(1), p95: +pct(ia, 0.95).toFixed(1) }
      : null,
    interpDeviationMs: report.interpGaps.length
      ? { avg: +avg(report.interpGaps).toFixed(1), p95: +pct(report.interpGaps, 0.95).toFixed(1) }
      : null,
    churn: { joinsSeen: report.churnJoins, leavesSeen: report.churnLeaves },
    rateLimit: { burst: burstN, deliveredToObserver: burstN - report.rateDropped, dropped: report.rateDropped, cap: MAX_RATE },
    fuzzIgnored: report.fuzzIgnored,
    fuzzTotal: fuzz.length,
    fuzzSurvived: okAfter,
    oversizeClosed: !!report.oversizeClose,
    reconnectOk: !!report.reconnectOk,
    hiddenTabPaused: !!report.hiddenSkipped,
    budget: {
      sendHz: SEND_HZ,
      billedRequestsPerMovingPlayerSecond: +(SEND_HZ / 20).toFixed(3),
      billedRequestsPerMovingPlayerDay: Math.round(86400 * SEND_HZ / 20),
      freePlanRequestsPerDay: 100000,
      fullyActivePlayersAroundTheClock: +((100000 * 20) / (SEND_HZ * 86400)).toFixed(2),
      playerHoursPerDay: +((100000 * 20) / (SEND_HZ * 3600)).toFixed(1),
      example20PlayersHalfMoving3h: dailyAt5(20 * 0.5 * 3),
    },
    errors: report.errors.slice(0, 8),
  };

  console.log("\n== Summary ==");
  console.log(JSON.stringify(out, null, 2));

  const fails = [];
  if (opened.filter(Boolean).length < n * 0.9) fails.push("too many bots failed to get welcome");
  if (perPlayer < 3 || perPlayer > 7) fails.push(`send rate ${perPlayer.toFixed(2)}/s not near 5`);
  if (report.rateDropped < burstN - MAX_RATE - 2) fails.push("rate limit did not drop enough burst messages");
  // rate: observer may get up to MAX_RATE (8). dropped should be >= 40-8-2 = 30
  if (obsPos > MAX_RATE + 2) fails.push(`rate limiter allowed ${obsPos} msgs through`);
  if (report.fuzzIgnored < fuzz.length - 1) fails.push("fuzz closed or wasn't ignored");
  if (!okAfter) fails.push("valid pos after fuzz failed");
  if (!report.oversizeClose) fails.push("oversize frame did not close the socket");
  if (!report.reconnectOk) fails.push("reconnect failed");
  if (report.churnLeaves < 10) fails.push("churn leaves not observed");
  if (fails.length) {
    console.error("\n[sim] FAILURES:\n - " + fails.join("\n - "));
    process.exit(2);
  }
  console.log("\n[sim] all protocol checks passed");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
