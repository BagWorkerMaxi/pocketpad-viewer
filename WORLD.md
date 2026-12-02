# Pocket World

Live on Pocket Almanac (single player, free): https://pocket-viewer.vercel.app/#/world

Multiplayer is left in the source behind `MP_ENABLED = false` and is not shown or connected on the live site.

A free, unofficial 3D garden of all 2,500 Pocket Pad Pockets. Visitors type a Pocket number or paste a 0x wallet (no wallet connect, no sign-in) and roam as that Pocket. This is a community tool, not affiliated with Pocket Pad.

## How it works

1. The almanac (`public/app.js`) loads `snapshot.json` and later refreshes live owners (`/api/live`, every 60s) and plant state (`/api/state`, every 10 minutes). Those are the same public endpoints the rest of the site already uses.
2. Opening `#/world` or `#/world/<id>` dynamically imports `public/world.js`, which then imports `three.js`. Neither file is downloaded until the visitor actually enters World (or presses a World link). The main site’s first load is unchanged.
3. `openWorld(app, params, hooks)` mounts a HUD into `#world`, lays out plots by owner wallet (`world-data.js`), and starts a `requestAnimationFrame` loop. `syncWorld()` is called whenever live data arrives so plots and thirsty highlights stay in sync.
4. World itself makes **no third-party network calls**. Polling pauses while the tab is hidden; so does the 3D frame loop.
5. Share links `/w/world/<id>` are served by `api/share.js` (Open Graph + Twitter tags) and a unique 1200×630 card from `api/og-world.js` (Pocket number, stage, rarity). Optional `?at=x,z&look=yaw,pitch,dist` opens that camera view.

## What you can do

The garden is the point. The HUD stays quiet: Back, the title (clock), Go, sound and share up top; Photo, Find and Settings by the mini-map.

- **Roam** as a Pocket. Go accepts a number or a 0x wallet. The start form sits over the live garden with a quiet HUD (just Back and the title). Recents and suggestions sit under the card.
- **Sky** follows the visitor’s **local time** (the browser clock, including DST and fractional offsets such as +5:45). The clock shows the time of day and the phase, for example `14:00 · day`. Tap the title to lock Day or Night, or leave it “By the clock.” Dawn and golden-hour lighting, the intro, Tour, and photo-frame colours all follow that same sky. The sky, fog, sunlight, pond and garden overview still shift a little with the time of year, but no season name is shown. Distance uses a cinematic fog curve (a soft mid-field fade and a little ground haze) so far plots recede, without a heavy depth-of-field pass.
- **Weather** is Clear or a light rain, set in Settings.
- **Find** opens one short menu: thirsty plants, garden overview, a tour, other Pockets on this plot (when there are some), and hide the controls.
- **Thirsty plants** get a soft glow on the map and a list you can jump from.
- **Garden overview** is a zoomed-out illustrated map of every plot, with a north mark, a gold outline on your home plot, and rarity or “mine” filters.
- **Photo** always opens a share-ready preview. You can frame it (typography and a Pocket World wordmark, coloured for day, golden hour or night), pick This view, Post (4:5) or Story (9:16), then Share, Save, or Done. Escape closes the preview. On iPhone you can also press and hold the image to save it to Photos.
- **First open** (when motion is allowed) is a short typographic reveal over the live garden — the title, then your Pocket — then the camera eases in. Tap or any key skips it. Reduced motion and Save-Data skip it automatically. Hiding the controls later can show a one-line hint; the intro itself does not. While the garden is loading, the same typographic style is used (“Planting the garden…”) instead of a boxed card.
- **Live changes** (a plant watered, a new reveal) show as a brief toast and a pulse on the map. There is no activity list.
- **Quality** is Auto, Low, Medium or High. Auto sheds effects if the GPU struggles. Prefer Auto on phones.
- **Sound** is off until you turn it on. Soft synthesised garden ambience (wind, a quiet harmonic bed, pond, rain, and sparse birds or night chirps that follow the sky). No audio files. Coming back to the tab resumes sound if you left it on.
- **Play mode** is Single player by default (current garden, zero extra network) or Multiplayer. The choice is remembered on this device. Multiplayer shows other visitors live as small “roaming as #N” name tags with their Pocket’s look, at their position. Tags are not verified. There is no chat and no accounts. If the multiplayer server is not configured or is unreachable, the start screen and a tiny status chip say “Multiplayer is offline right now” and the garden still works. A Save-Data / reduced-data preference starts in Single player; you can still opt in. The multiplayer script is only loaded when you choose Multiplayer and a server URL is set.

## What we left out (on purpose)

Fewer, better controls. These were removed or folded in because they were redundant, half-finished or cluttered the HUD:

- Visit-a-friend dialog and walk-autopilot — Go already takes a number or a wallet. (Leftover code for that dialog was removed.)
- A separate “Share this view” control — the header Share button already copies a link to the current camera.
- The Activity dock / list — toasts and map pulses are enough.
- 3D rarity-colour overlay, random-seed / spirit / rare jumps — the overview filters cover this more clearly.
- “Next thirsty” as its own item — the thirsty list is enough.
- Poster theme and size grids in Settings — frame colours still follow the sky, and aspect (This view / Post / Story) lives on the photo preview.
- Extra header sky / camera / weather emoji buttons — sky is the title or Settings; weather is in Settings; V or a double-tap resets the camera.
- A “Dest” legend swatch and the walk-distance chip.
- Chatty toasts (welcome, tour ended, camera reset) and “Wallet Wrapped” on the plot chip.

Decorative gimmicks from an earlier round (pet, stones, gnome, butterflies, fireflies, shooting stars, spirit trail, halo) stay out.

## Files

| Path | Role |
| --- | --- |
| `public/world.js` | Garden, player, HUD (Single / Multiplayer choice; lazy-loads the client) |
| `public/world-mp.js` | Multiplayer client (loaded only when Multiplayer is chosen and a URL is set) |
| `public/world.css` | World HUD styles |
| `public/world-data.js` | Layout, plant state, movement styles |
| `multiplayer/` | Cloudflare Worker, protocol, local dev server, sim, deploy notes (see `multiplayer/README.md`) |
| `public/vendor/three.module.min.js` | three.js r170 (MIT) |
| `public/app.js` | Route, data, lazy-load World |
| `api/share.js` | `/w/world/<id>` preview HTML |
| `api/og-world.js` | Dynamic PNG share card |
| `lib/world-share.js`, `lib/world-meta.json`, `lib/og-atlas.*` | Card copy, rarity table, typography atlas |
| `public/og-world.png` | Generic World share image |

`scripts/build-data.mjs` refreshes `lib/world-meta.json` whenever the snapshot is rebuilt, so share cards stay aligned with rarity data.

## Tuning

Constants live in `CFG` at the top of `world.js`:

- `POLL_MS` (default 60s) — sky clock + plot re-sync while World is open. Does not add extra API calls; live data still comes from the host app.
- `THIRST_MAX` — cap on thirsty glow rings (one instanced draw call).
- `MP_URL` — WebSocket URL for Multiplayer. Leave empty on previews and until a Cloudflare Worker is deployed. On localhost the client falls back to `ws://127.0.0.1:8788/ws`.

Sky lock is stored as `world:sky` (`auto`, `day`, `night`). Play mode is `world:mp` (`0` or `1`). A local-only override `world:mpUrl` can point at `wrangler dev`.

Quality (Auto / Low / Medium / High) scales pixel ratio, shadows and extra effects. Auto will drop to Low if the GPU is struggling, and on a phone it drops resolution a little sooner (and raises it more cautiously) than on a desktop.

## Bundle (current)

| File | Size (approx.) |
| --- | --- |
| `world.js` | 247 KB |
| `world.css` | 35 KB |
| `world-mp.js` | 19 KB (only if Multiplayer is on) |
| `world-data.js` | 18 KB |
| `three.module.min.js` | 676 KB |

three.js is only fetched when World opens. Vendor assets are cached for a week (`vercel.json`); `world.js` / `world.css` for an hour at the edge, with stale-while-revalidate.

## Keyboard (desktop)

Walk WASD or arrows · Shift run · Q/E look · F or / go to a number or wallet · V reset camera · P photo · T tour · I hide controls · O garden overview · H or ? settings · Esc backs out of overlays. Tab stays inside Settings, Photo, the overview and the thirsty list. Changing the address mid-intro (Back, or a new Pocket link) closes the intro cleanly. A gamepad, if one is connected, uses the left stick to walk, the right stick to look, and the face or shoulder buttons to burrow or rise.

## First load, quality and fallbacks

World stays off the almanac until a visitor aims at a World link (hover, focus, or press). That warms `world.js`, `world-data.js` and three.js with modulepreload, then the dynamic import. Gzipped that is about 68 KB + 18 KB + 171 KB. `world-mp.js` is not preloaded and is not fetched in Single player.

Auto quality samples smoothed frame rate once a second, with a few seconds of cooldown after a pixel-ratio change, so resolution does not pump up and down. Debug hooks are installed once; stats are published once a second, not every frame.

If WebGL is missing, or the garden hits a runtime error, a short card appears with a still image, a Try again button, and a link back to the almanac — not a blank page. Reduced motion skips the intro. A Save-Data or reduced-data preference starts at a lower pixel ratio and also skips the intro.

Sprite art is packed into a seed / plant / spirit atlas from the last snapshot. Live data can move a Pocket to a later stage before that atlas is rebuilt. World then reuses the Pocket’s earlier-stage art (a just-sprouted plant may still look like its seed) instead of drawing a placeholder. There is no circular “blob” sprite; if a Pocket has no art in any stage, it is left undrawn rather than shown as a green sphere. A HUD thumb with no art at all is a small diamond, not a circle.

The photo preview hides the picture until the file is ready, and dismisses the “Taking photo…” toast so you don’t sit on an empty frame. From high above, pond water uses a softer highlight so it doesn’t flash a checkerboard, and the surface picks up a little of the sky colour (warmer at dusk, greyer in rain). Weather eases in and out a bit more slowly. Trees and plant billboards take a light wind sway. On a touch screen, a look-drag and the joystick keep a short coast after you lift your finger. A standard gamepad can walk (left stick), look (right stick) and burrow or rise (face / shoulder buttons). The heavier underground roots wait for an idle moment, or the first burrow, so the first frame of the garden can appear sooner.

While a seed is underground, surface plants, trees, lily pads, grass, flowers and pocket labels are hidden. A dirt wall, lid and a thin lip around the pond share one dirt skin, and the wall height follows the lid, so the ceiling reads as one volume. You can’t burrow right up to the water. The Sit button hides when the thirsty list or photo preview is open. On a phone, toasts sit above the stick instead of covering the Pocket chip. On a very small phone (around 320px wide) the top bar stays on one row and the Pocket card drops the long “moves” line so the garden stays visible.

Zoom can go in close, to a first-person-ish shoulder view. Any nearby sprite — your Pocket, other visitors, and tall plants or spirits — fades out with a smooth alpha as it nears the camera, starting earlier for taller billboards, so a close shot does not clip a huge spirit into the lens. The camera eases around trees and signs instead of clipping through them. Standing on a plot, a soft wash of light follows the time of day (warmer at golden hour, quieter at night). Find, a map jump, or “also here” travels between Pockets with a short eased camera move instead of a hard snap (reduced motion still snaps). Closing World from a Pocket’s “Roam in 3D” link returns to that Pocket’s almanac card, not just the Garden tab. Share links accept `?at=x,z&look=yaw,pitch,dist`. A first load of World (page, snapshot, live state, three.js, scripts and atlases) is about 3.9 MB.

## Known limits

- The test machine and many phones use software or modest GPUs; Auto quality keeps the frame rate near 60 by cutting effects first. Software-GL screenshots can look grainy.
- Until the sprite atlas is rebuilt, a Pocket that sprouted (or rose) after the last pack keeps its older sprite rather than a new plant or spirit drawing.
- Close-camera fade is a smooth alpha, not a sparkly dither, but a very near, half-faded sprite can still look a little ghostly on software-GL screenshots. Fade is computed from the plant's root (not each vertex), so a close or leaning billboard no longer tears into a stitched atlas fragment. A ground shadow uses the same fade origin and size pad as its sprite, so it never outlives the plant (including the local player's hidden garden plant, and the player's own shadow when they fade).
- The underground skylight shaft can still throw a light stripe across the pond wall; the lid and wall themselves now share one dirt colour.
- A first visit on a slow 3G-like link is about 3.9 MB, so the garden can take a minute or more to appear; once loaded, World keeps running if the network drops. Rain and dusk tints on the pond are easiest to see from a lower, grazing camera, not from high above the water.
- Open Graph cards encode typography into a PNG in the serverless function (~30–70ms after a warm start). Social crawlers must be able to reach `/api/og-world?id=`. On a protected Vercel preview, crawlers that do not keep the share-link cookie may still hit SSO on the image. Rarity comes from the last snapshot build; stage prefers live official API data when it answers in time.
- Hidden tabs do not poll. Coming back refreshes live owners once.
- Multiplayer is off on the public preview until a Cloudflare Worker is deployed and `CFG.MP_URL` is set (the owner must approve that login and deploy). Local testing uses `node multiplayer/dev-server.mjs`. The free Workers plan’s daily request budget is tight for a packed room moving all day — see `multiplayer/README.md` for the maths. Name tags are unverified “roaming as #N” labels, not proof of identity.


## Community memorial

A quiet, unofficial tribute may appear as a doorway near the central pond. Walking or flying through the door leads to a calm memorial room, where a framed portrait of Warren Buffett (1930–2026) hangs at the centre and every spirit Pocket in the garden drifts slowly in layered orbits around it. Find → Memorial takes you to the door. The optional share query `?memorial=1` opens already inside the room. Spirit art is shown without owner names or wallets. It is a community memorial from visitors to this garden. It is not official, and it is not affiliated with Warren Buffett, his family, Berkshire Hathaway, or Pocket Pad. There is no token, advertisement, or promotional link attached to it.

The memorial is on (`MEMORIAL_ENABLED = true` in `world.js`) and is not announced anywhere else on the site: no banner, no promo, no post. Add `?memorial=0` to the address to hide it (no door, no Find entry, no map legend). Leave the room by walking back out through the far door, with Esc, or with the “Leave the memorial” button. Regression checks live in `scripts/test-memorial.py`; `scripts/test-thirst-move.py` and `scripts/guard-spheres.py` also run on the merged build.

Portrait credit: U.S. International Trade Administration, 17 April 2015, public domain (U.S. government work, 17 U.S.C. § 105). Source: Wikimedia Commons, “Warren Buffett at the 2015 SelectUSA Investment Summit (cropped),” https://commons.wikimedia.org/wiki/File:Warren_Buffett_at_the_2015_SelectUSA_Investment_Summit_(cropped).jpg . A compressed WebP copy lives at `public/memorial/buffett.webp`. See `public/memorial/ATTRIBUTION.txt`.

## Credits

- **three.js** r170, MIT License — [license text](public/vendor/three-LICENSE.txt), https://threejs.org
- Pocket data and official images belong to Pocket Pad; this viewer only reads their public API and on-chain data, unofficially, for fans.
- Ambient sound is synthesised with the Web Audio API (no audio files, no third-party streams). Sound stays off until the visitor turns it on.
