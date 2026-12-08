# Pocket Almanac (unofficial)

A free, live field guide to all 2,500 Pocket Pad "Pockets" on Robinhood Chain.

**Live:** https://pocket-viewer.vercel.app

Not affiliated with Pocket Pad. No wallet connect, no sign-in.

## Features
- **Almanac**: every Pocket with live stage (seed, plant, spirit), owner, rarity, traits and market listings. Search by number or wallet, filter and sort. Data refreshes every day, and live owners and plant state update while the page is open.
- **Pocket World** (`#/world`): a 3D garden of all 2,500 Pockets laid out by owner. Roam as your Pocket, see thirsty plants, take a tour, view the garden map, and take framed share photos (post or story size). The sky follows your local time. See `WORLD.md`.
- **Pocket AR**: on a phone, open any Pocket and tap **View AR** to drop it anywhere (desk, bed, park, street) and pinch to make it tiny or huge. Works on iPhone (AR Quick Look) and Android.
- **Pocket Wrapped** (`#/wrapped`): swipeable story cards for any Pocket, plus Wallet Wrapped for a whole wallet.
- **Meme Maker** (`#/meme`): 15 drawn scenes and real-data captions for any Pocket, exported as PNG.
- **Pocket Run** (`#/play`): a mini-game with all-time Seeds, Plants and Spirits leaderboards.
- **Profile banners** (`#/banner`): type a Pocket number and download an X header (1500×500) and a profile picture (400×400), drawn in the browser from the Pocket's art, stage and traits, with three backgrounds (Ink, Paper, Dusk). Free, no sign-in.
- **Wallet banners** (on the same `#/banner` page): paste the 0x wallet address that owns your Pockets and download the same header (1500×500) and profile picture (400×400) showing them all, with the wallet shortened and a count. Up to 6 Pockets are shown big with names, 7 to 30 in a grid beside the wallet text, and more than 30 in a dense grid under it (about 20×5 for 100). A wallet with more than 100 shows its best 100 plus a “+N more” tag. Ownership comes from the latest daily snapshot.
- **Growth timeline** (`#/timeline/<number>`, linked from every Pocket's page): a Pocket's story from mint to today, grouped by owner: minted, planted, a watering summary per owner stretch (days watered, longest streak, lapses), every hand-over (with the “back to a seed” reset), and the day it became a spirit. `scripts/timeline.mjs` reads the contract's event log from the public RPC into static shards in `public/data/timeline/` and runs as part of `npm run snapshot` (a failure there keeps the previous files). Mint and hand-over times are block times, the rest come from the events; art is the current look and sale prices are not included. `scripts/test-timeline-data.py` cross-checks the files against Pocket Pad's own history and `scripts/test-timeline.py` checks the page.
- **Share cards**: links to a Pocket or a World view get their own preview image.

Contract `0x3a98de41a0df554f6b69ca1b5a1ad93a745ab1f2` (chainId 4663).

## How data flows
- `public/data/snapshot.json`: built-in snapshot (all 2,500 per-token states + metadata traits + on-chain `ownerOf`), so the page renders instantly.
- `api/live.js`: proxies `collections/pocket`, `market/pocket/stats`, all `market/pocket/listings` pages and recent activity. Edge-cached 30s. The browser polls it every 60s.
- `api/state.js?part=0..4`: re-fetches every token's state from `api.pocketpad.io/pockets/pocket/<id>` (500 ids per part). Edge-cached 10 min. The browser polls it every 10 min.
- `api/pocket.js?id=N`: live state + listing + trait shares for the detail panel. The browser also reads token metadata (`pocketpad.io/api/pocket/<id>`) and `ownerOf` from the public RPC directly; both allow CORS.
- A proxy is needed because `api.pocketpad.io` only allows the `https://pocketpad.io` origin.

## Meme Maker (`#/meme`, `#/meme/<id>`)
`public/meme.js` (UI, data, stat cards, captions), `meme-templates.js` (15 code-drawn scenes), `meme-text.js`
(56 joke lines with real-data conditions, 76 captions), `meme-draw.js` (canvas helpers). Art comes from the atlas
sprite sheets (cropped on a canvas) plus one same-origin card image per Pocket via `api/img.js` (validated id + stem,
cached immutable), so the canvas stays untainted for PNG export. Stats come live from `/api/pocket` when a meme is made.

## Sprite atlases
Pocket Pad's image host allows ~240 requests/min per visitor, so the tile worlds draw sprites from
pre-built atlases (`public/atlas/{seed,plant,reveal}-{day,night}.png` + `manifest.json`), built by
`scripts/atlas.py` (needs Pillow; caches immutable sprites in `data/sprites/`). Any Pocket whose live
image changed since the atlas was built is fetched individually, throttled to ~150/min.

## Pocket AR
Each Pocket has a USDZ (iPhone) and GLB (Android) model built from the snapshot. They ship as split packs
(`packs/ar-usdz-*.zip`, `packs/ar-glb-*.zip`) and are served by `api/usdz.js` and `api/glb.js` through
rewrites from `/ar/pocket-<id>.usdz` and `.glb`. The daily refresh rebuilds and redeploys them.

## Commands
```
npm run dev        # local server on :8787 (serves public/ and runs api/*.js)
npm run snapshot   # refetch everything into data/raw.json and rebuild public/data/snapshot.json (~6 min) + rebuild atlases
vercel deploy --prod   # deploy (Vercel Hobby, free). api/*.js become serverless functions.
```
