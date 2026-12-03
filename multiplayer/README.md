# Pocket World multiplayer (Cloudflare Workers, free plan)

Live visitors appear in the garden as small `#ID` tags with their Pocket’s look, at their live position. There is no chat, no accounts, and no identity check — tags are “roaming as #N”, unverified.

This folder is the **server**. The client lives in `/public/world-mp.js` and is loaded only when a visitor opts into Multiplayer. Single player stays the default and makes **zero** network calls to this server.

**Do not deploy until the owner says so.** Deploying needs a Cloudflare login, which they must approve. The Vercel preview ships with an empty server URL, so picking Multiplayer there shows “Multiplayer is offline right now” and falls back to the garden.

## Local testing (no Cloudflare account)

From the repo root (`/workspace/pocketpad-world` or a checkout):

```bash
# 1. Garden (already the usual local server)
npm run dev
# http://localhost:8811/#/world/2208

# 2. In another terminal: the multiplayer dev server
#    Speaks the same protocol as the Worker.
node multiplayer/dev-server.mjs
# listens on ws://127.0.0.1:8788/ws
# GET http://127.0.0.1:8788/stats  — occupancy

# 3. Optional load / protocol test (60–100 bots, fuzz, rate limits)
node multiplayer/sim.mjs
```

On `localhost` / `127.0.0.1`, the client automatically uses `ws://127.0.0.1:8788/ws`. Open two browser tabs of `http://localhost:8811/#/world/2208`, choose **Multiplayer** on the start screen (or in Settings), and you should see each other’s `#ID` tags move.

To point the client at another local URL (for example `wrangler dev` on port 8790):

```js
localStorage.setItem('world:mpUrl', 'ws://127.0.0.1:8790/ws');
```

Clear it with `localStorage.removeItem('world:mpUrl')`. This is a local-only override; the deployed Vercel build only uses `CFG.MP_URL` in `public/world.js`, which stays empty until go-live.

### Optional: run the real Worker locally

If you want to exercise `worker.js` itself (still no Cloudflare login if it stays local):

```bash
cd multiplayer
npx wrangler dev
# http://127.0.0.1:8790  →  ws://127.0.0.1:8790/ws
```

Then set `world:mpUrl` as above, `wrangler dev` may prompt to log in for some features; if it does, stop and keep using `dev-server.mjs` until the owner approves a login.

## Go-live (when the owner says so)

These steps need a Cloudflare account on the **Workers Free** plan and the owner’s approval for `wrangler login` and `wrangler deploy`. Nothing in this repo is pushed or deployed automatically.

1. Install the CLI once: `npm i -g wrangler` or use `npx wrangler`.
2. `cd multiplayer`
3. `wrangler login` — opens a browser; the owner signs in to Cloudflare.
4. `wrangler deploy` — first deploy applies the `v1` migration (`new_sqlite_classes = ["GardenRoom"]`). The free plan **requires** SQLite-backed Durable Objects; this repo is already set up that way (`wrangler.toml`).
5. Note the URL wrangler prints, typically:
   `https://pocket-world-mp.<subdomain>.workers.dev`
   The client connects to `wss://pocket-world-mp.<subdomain>.workers.dev/ws`
6. Put that URL in the client: in `public/world.js`, set
   ```js
   MP_URL: 'wss://pocket-world-mp.<subdomain>.workers.dev/ws',
   ```
   Leave it empty (`''`) on any build you do not want talking to the live room (previews, screenshots, offline demos).
7. Ship a new Vercel **preview** first (never `--prod` until the owner asks). Confirm two tabs see each other, then decide on production later.

Changing `wrangler.toml` class names later needs a new migration tag. Do not delete `new_sqlite_classes` after the first deploy.

## Protocol (short)

JSON frames, max 512 bytes. Unknown fields are ignored. IDs are integers 1–2500 only.

Client → server:

- `{"t":"hello","i":2208}` once after open
- `{"t":"pos","x":…,"z":…,"y":…,"w":yaw,"k":0|1|2|3}` at most ~5/s, and only when the pose changed (`k` is walk / fly / burrow / sit)
- `{"t":"bye"}` on a clean leave (the socket also closes)

Server → client:

- `welcome` `{t,s,r,n}` — your session id, room name, occupancy
- `join` `{t,s,i,x?,z?,y?,w?,k?}`
- `pos` `{t,s,i,x,z,y,w,k}`
- `leave` `{t,s}`
- `count` `{t,n}`
- `full` when every shard is at the cap (HTTP 409/503 on the handshake)

Rooms are `garden-0` … `garden-7`. Each holds up to 60 sockets; a new connection rolls to the next room with space. The server clamps every numeric field, drops oversize frames (close 1009), and rate-limits each connection to 8 messages/s (extras are dropped, not queued). No free-text fields exist in the protocol.

## Free-plan limits (Workers Free, as of late 2025 / 2026)

Durable Objects on the free plan must use the SQLite storage backend (this project does). Daily free limits reset at 00:00 UTC. **If you exceed any one of them, further operations of that type fail** until the next reset — the garden itself stays up (single player), Multiplayer will show offline / reconnecting.

| Meter | Free included | What happens when exceeded |
| --- | --- | --- |
| Requests | 100,000 / day | New connections and incoming messages start failing; clients see reconnecting then “offline”. |
| Duration | 13,000 GB-s / day | The room stops processing until reset. Hibernation is used so idle rooms are not billed for duration. |
| SQLite storage | 5 GB / account | Not a practical concern here — presence is in memory / attachments, not a growing database. |
| SQL rows read / written | 5M / 100k per day | Unused by this worker. |

Incoming WebSocket **messages** are billed at **20:1** (100 messages = 5 requests). Outgoing messages and protocol pings are free. The first HTTP upgrade is 1 request.

### Capacity at ~5 updates/s

A moving player sends at most 5 position messages per second (0 when still or when the tab is hidden).

- Billable request-equivalents per moving player per second: `5 / 20 = 0.25`
- All-day one moving player: `0.25 × 86,400 ≈ 21,600` of the 100,000 daily requests (~22%)
- Daily budget ≈ **111 player-hours** of continuous movement, or about **4–5 fully-active players around the clock**
- A busy evening of 20 people, moving half the time, for 3 hours: `20 × 0.5 × 5 × 3 × 3600 / 20 ≈ 27,000` requests — comfortable
- 60 people moving all day would blow past the request cap in roughly two hours; the room cap of 60 is a peak, not a 24/7 target on the free plan

Duration: a Durable Object is billed for wall-clock time only while it is not eligible to hibernate (128 MB assumed). One busy room awake 24/7 is about 11,000 of the 13,000 GB-s, so a packed room that never quiets down is tight; typical on-and-off visits leave plenty of headroom.

Practical advice: keep `CFG.MP_URL` off until you want the live room; watch the Cloudflare dashboard the first week; if the daily request graph approaches 100k, either ask people to use Single player, or consider Workers Paid later.

## Client rules (already implemented)

- Default is Single player; the choice is remembered in `localStorage` (`world:mp`).
- Save-Data / reduced data starts in Single player (you can still opt in).
- Hidden tabs pause sending; leaving World or closing the tab disconnects cleanly; reconnect uses backoff + jitter.
- At most the nearest ~28 remotes are drawn; stale visitors hide after ~10s without updates.
- Name tags are `#ID` only. No third-party calls except the configured WebSocket URL, and only when Multiplayer is chosen. `world-mp.js` is not loaded in Single player.
