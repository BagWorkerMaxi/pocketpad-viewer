"""Garden Timelapse pictures: the Pocket's OWN image at every step it went through (Seed, each growth step as it is
watered, thirsty and wilting fades, Spirit).
Pocket Pad keeps every rendered state of a Pocket in its public image store, named by the state:
  <store>/img/pocket/v<ver>-<id>-l<level>-<state>-h<tier>-<gen>-a/hero.png
  level  = growth step, from the chain's wateredDays (day 1..11 one step a day, then slower; max seen 22)
  state  = fresh (<24h since the last watering) | thirsty (24h) | wilting (48h) | critical (~60h)  (docs: 72h = dies)
  tier   = h1/h2 on the 1st/2nd consecutive watering after a streak reset ("recovers over three days"), else h0
  ver    = art revision: v6 until Nov 24 05:12 IST, v7 after (v7 re-rendered the old ones, mostly byte-identical)
The chain's own watering times (scripts/timelapse-water.json, from timelapse.mjs) give each step's exact time. We look up
each wanted picture (HEAD, free), download each distinct one once (cached in data/heroes), crop the scene around the Pocket
and pack distinct tiles into sheets: public/timelapse/tiles-N.webp + art.json. A picture the store does not have is left
out (the tile keeps its previous picture) and counted in art.json 'missing'. Never invents art."""
import json, os, re, sys, time, collections, hashlib, datetime, email.utils, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor
from PIL import Image
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TL = os.path.join(ROOT, 'public', 'data', 'timelapse.json'); WJ = os.path.join(ROOT, 'scripts', 'timelapse-water.json'); RAW = os.path.join(ROOT, 'data', 'raw.json')
CACHE = os.path.join(ROOT, 'data', 'heroes'); PC = os.path.join(ROOT, 'data', 'probe-cache.json'); OUT = os.path.join(ROOT, 'public', 'timelapse')
STORE = 'https://d2z81y6vq2f6hz.cloudfront.net/img/pocket'; GEN = 'g47bf0ea44817ed89'
TW, TH, CX, WIN = 60, 48, 1070, 840        # tile: an 840x672 window of the 2064x672 scene centred on the Pocket (14 scene px per tile px)
COLS, PER = 64, 2048                        # tiles per sheet: 64 x 32
HR = 3600
KIND = {'fresh': 0, 'thirsty': 1, 'wilting': 2, 'critical': 3}   # kind code stored with each step
THR = [('thirsty', 24 * HR), ('wilting', 48 * HR), ('critical', 60 * HR)]
CUT = datetime.datetime(2026, 11, 24, 5, 12, tzinfo=datetime.timezone(datetime.timedelta(hours=5, minutes=30))).timestamp()   # v7 starts
UA = {'user-agent': 'pocket-viewer-timelapse (unofficial fan viewer)'}
TC = os.path.join(ROOT, 'data', 'tiles'); os.makedirs(TC, exist_ok=True)
os.makedirs(CACHE, exist_ok=True); os.makedirs(OUT, exist_ok=True)
tl = json.load(open(TL)); wj = json.load(open(WJ)); raw = json.load(open(RAW)); by = {p['id']: p for p in raw['pockets']}
T0, T1 = tl['t0'], tl['t1']; N = len(tl['tok'])
assert wj['lastBlock'] == tl['lastBlock'], 'run scripts/timelapse.mjs first'
try: pc = json.load(open(PC))
except Exception: pc = {}

class NetErr(Exception): pass
import http.client, threading
HOST = STORE.split('/')[2]; PATH = '/' + '/'.join(STORE.split('/')[3:]); _tl = threading.local()
def get(url, method='GET'):
    """One request over a kept-alive connection (per thread). 403/404 -> (None, None)."""
    path = PATH + url[len(STORE):]
    for t in range(6):
        try:
            c = getattr(_tl, 'c', None)
            if c is None: c = _tl.c = http.client.HTTPSConnection(HOST, timeout=30)
            c.request(method, path, headers=UA); r = c.getresponse(); body = r.read()
            if r.status in (403, 404): return None, None
            if r.status == 200: return {k.lower(): v for k, v in r.getheaders()}, body
            raise OSError(r.status)
        except Exception:
            try: _tl.c.close()
            except Exception: pass
            _tl.c = None; time.sleep(1 + 2 * t)
    raise NetErr(url)
def probe(stem, tabs):
    """(last-modified, etag) of a stored picture, or None. Misses are re-checked while they could still be rendered later."""
    c = pc.get(stem)
    if c is not None and (c[0] or c[2] > tabs + 3 * 86400): return (c[0], c[1]) if c[0] else None
    h, _ = get(f'{STORE}/{stem}/hero.png', 'HEAD')
    if h is None: pc[stem] = [0, '', time.time()]; return None
    lm = email.utils.parsedate_to_datetime(h['last-modified']).timestamp(); pc[stem] = [lm, h['etag'].strip('"'), time.time()]; return lm, pc[stem][1]
def save_pc():
    for _ in range(20):
        try: snap = dict(list(pc.items())); break
        except RuntimeError: time.sleep(0.05)
    json.dump(snap, open(PC + '.tmp', 'w'), separators=(',', ':')); os.replace(PC + '.tmp', PC)
def stem_of(url): return url.split('/img/pocket/')[1].split('/')[0] if url else None

# level reached for a given wateredDays, learned from today's plants
wl = collections.defaultdict(collections.Counter)
for p in raw['pockets']:
    if p['dead'] or p['seed'] or not p['img'].get('hero'): continue
    m = re.match(r'v\d+-\d+-l(\d+)-', stem_of(p['img']['hero']))
    if m: wl[p['wateredDays']][int(m.group(1))] += 1
wmap = {w: c.most_common(1)[0][0] for w, c in wl.items()}
def level(w):
    if w in wmap: return wmap[w]
    lo = [k for k in sorted(wmap) if k < w]; return wmap[lo[-1]] if lo else 1
tier = lambda s: s if s in (1, 2) else 0

# ---- 1. the pictures wanted: per token, per plant period, [(abs time, level, state, tier)] from the chain's watering times
want = {}; ends = {}
for i in range(1, N + 1):
    a = tl['tok'][i - 1]; plants = []
    for k in range(1, len(a), 2):
        if a[k] == 1: plants.append([a[k + 1], None])
        elif plants and plants[-1][1] is None: plants[-1][1] = a[k + 1]
    ws = wj['w'][i - 1]; assert len(ws) == len(plants), (i, len(ws), len(plants))
    per = []
    for (st, en), flat in zip(plants, ws):
        end = en if en is not None else T1 - T0
        reqs = []; ev = [(flat[q], flat[q + 1], flat[q + 2]) for q in range(0, len(flat), 3)]
        for n, (t, w, s) in enumerate(ev):
            L = level(w); reqs.append((t, L, 'fresh', tier(s)))
            nxt = ev[n + 1][0] if n + 1 < len(ev) else end
            for name, d in THR:
                if t + d < nxt and t + d < end: reqs.append((t + d, L, name, 0))
        per.append(reqs)
    want[i] = per
nreq = sum(len(r) for p in want.values() for r in p); print('plant pictures wanted', nreq, flush=True)

# ---- 2. look each one up (HEAD): v6 before v7 existed, v7 after
def versions(tabs): return (6, 7) if tabs < CUT else (7, 6)
jobs = []
for i, per in want.items():
    for reqs in per:
        for (t, L, st, h) in reqs: jobs.append((i, t, L, st, h))
def look(j):
    i, t, L, st, h = j; tabs = T0 + t
    try:
        for v in versions(tabs):
            s = f'v{v}-{i}-l{L}-{st}-h{h}-{GEN}-a'; r = probe(s, tabs)
            if r: return s, r[0], r[1], v
        return None
    except NetErr: return 'ERR'
t0 = time.time(); found = {}; todo = list(dict.fromkeys(jobs))
for rnd in range(4):
    with ThreadPoolExecutor(64) as ex:
        for n, r in enumerate(ex.map(look, todo)):
            if r != 'ERR': found[todo[n]] = r
            if n % 3000 == 0: print('pass', rnd, 'looked up', n, '/', len(todo), round(time.time() - t0), 's', flush=True); save_pc()
    todo = [j for j in todo if j not in found]; save_pc()
    print('pass', rnd, 'network errors left', len(todo), flush=True)
    if not todo: break
for j in todo: found[j] = None   # still unreachable: counted as missing, a rerun picks them up

# diagnostics: how close is each picture's first-render time to the chain time it is placed at?
dz = collections.defaultdict(list); vcount = collections.Counter(); later = 0
for j, r in found.items():
    if not r: continue
    s, lm, et, v = r; vcount[v] += 1
    if abs(lm - (T0 + j[1])) <= 600: dz[j[3] + '+-10min'].append(1)
    dz[j[3] + ' total'].append(1)
    if v == 7 and T0 + j[1] < CUT: later += 1
print('found by state', {k: len(v) for k, v in sorted(dz.items())}, 'versions', dict(vcount), 'v7 stand-ins before v7 existed', later, flush=True)

# ---- 3. steps per period (consecutive identical pictures merged), seeds, spirits
steps = {}; miss = collections.Counter(); etag_stem = {}
for i, per in want.items():
    out = []
    for reqs in per:
        seq = []
        for (t, L, st, h) in sorted(reqs, key=lambda x: x[0]):
            r = found[(i, t, L, st, h)]
            if not r:
                miss['fresh' if st == 'fresh' else st] += 1; continue
            s, lm, et, v = r; etag_stem.setdefault(et, s)
            if seq and seq[-1][1] == et: continue
            seq.append((t, et, KIND[st]))
        out.append(seq)
    steps[i] = out
def find_seed(i):
    p = by[i]
    if p['seed']: return stem_of(p['img'].get('hero'))
    for v in (6, 7, 5, 4, 3):
        s = f'v{v}-{i}-l0-fresh-h0-{GEN}-a'
        if probe(s, 0): return s
def find_seed_safe(i):
    for _ in range(3):
        try: return find_seed(i)
        except NetErr: time.sleep(3)
with ThreadPoolExecutor(24) as ex: seeds = dict(zip(range(1, N + 1), ex.map(find_seed_safe, range(1, N + 1))))
save_pc()
spirit = {i: stem_of(by[i]['img'].get('hero')) for i in range(1, N + 1) if by[i]['dead']}
for i, s in seeds.items():
    if s: etag_stem.setdefault('seed:' + s, s)
for i, s in spirit.items(): etag_stem.setdefault('spirit:' + s, s)
print('distinct pictures', len(etag_stem), 'missing', dict(miss), flush=True)

# ---- 4. download each distinct picture once
def fetch(stem):
  try: return fetch1(stem)
  except NetErr: return False
def fetch1(stem):
    f = os.path.join(CACHE, stem + '.png')
    if os.path.exists(f) and os.path.getsize(f) > 0: return True
    h, data = get(f'{STORE}/{stem}/hero.png')
    if h is None: return False
    open(f + '.tmp', 'wb').write(data); os.replace(f + '.tmp', f); return True
stems = sorted(set(etag_stem.values()))
with ThreadPoolExecutor(32) as ex: ok = dict(zip(stems, ex.map(fetch, stems)))
print('downloaded/cached', sum(ok.values()), '/', len(stems), flush=True)

# ---- 5. tiles: crop, shrink exactly (14 scene px per tile px), dedupe identical tiles, order by first use
tile_of = {}; tiles = []; first_use = {}
def tile_id(stem):
    if stem in tile_of: return tile_of[stem]
    if not ok.get(stem): tile_of[stem] = -1; return -1
    tf = os.path.join(TC, stem + '.rgb')
    if os.path.exists(tf) and os.path.getsize(tf) == TW * TH * 3: im = Image.frombytes('RGB', (TW, TH), open(tf, 'rb').read())
    else:
        im = Image.open(os.path.join(CACHE, stem + '.png')).convert('RGB').crop((CX - WIN // 2, 0, CX + WIN // 2, 672)).resize((TW, TH), Image.BOX)
        open(tf + '.tmp', 'wb').write(im.tobytes()); os.replace(tf + '.tmp', tf)   # finished tiles are cached, so reruns only crop new pictures
    key = hashlib.md5(im.tobytes()).hexdigest()
    if key not in first_use: first_use[key] = len(tiles); tiles.append(im)
    tile_of[stem] = first_use[key]; return tile_of[stem]
# order: seeds first (everyone starts as one), then plant steps by time, then spirits
order = []
for i in range(1, N + 1):
    if seeds.get(i): order.append((0, seeds[i]))
for i, per in steps.items():
    for seq in per:
        for t, et, _k in seq: order.append((t, etag_stem[et]))
for i, s in spirit.items(): order.append(([tl['tok'][i - 1][k + 1] for k in range(1, len(tl['tok'][i - 1]), 2) if tl['tok'][i - 1][k] == 3][0], s))
for t, s in sorted(order, key=lambda x: x[0]): tile_id(s)
n_t = len(tiles); print('distinct tiles', n_t, 'of', len(stems), 'pictures', flush=True)
nsheets = -(-n_t // PER); sizes = []
SH = os.path.join(ROOT, 'data', 'sheet-hash.json')
try: shash = json.load(open(SH))
except Exception: shash = {}
for f in os.listdir(OUT):
    if f.startswith('tiles-') and f.endswith('.webp') and int(f[6:-5]) >= nsheets: os.remove(os.path.join(OUT, f))
for sh in range(nsheets):
    chunk = tiles[sh * PER:(sh + 1) * PER]; rows = -(-len(chunk) // COLS)
    key = hashlib.md5(b''.join(im.tobytes() for im in chunk)).hexdigest(); f = os.path.join(OUT, f'tiles-{sh}.webp')
    if not (shash.get(str(sh)) == key and os.path.exists(f) and os.path.getsize(f) > 0):   # sheets whose pictures did not change are kept as they are
        at = Image.new('RGB', (COLS * TW, rows * TH), (16, 10, 6))
        for k, im in enumerate(chunk): at.paste(im, ((k % COLS) * TW, (k // COLS) * TH))
        at.save(f + '.tmp.webp', lossless=True, quality=100, method=6); os.replace(f + '.tmp.webp', f); shash[str(sh)] = key
    sizes.append(os.path.getsize(f))
json.dump(shash, open(SH, 'w'))
print('sheets', nsheets, 'KB', [s // 1024 for s in sizes], 'total KB', sum(sizes) // 1024, flush=True)

# ---- 6. art.json: per token [seed, spirit, steps of plant 1, steps of plant 2, ...], steps = [dt, tile, dt, tile, ...]
art = []; miss2 = collections.Counter()
for i in range(1, N + 1):
    sd = tile_id(seeds[i]) if seeds.get(i) else -1
    if sd < 0: miss2['seed'] += 1
    sp = tile_id(spirit[i]) if i in spirit else -1
    if i in spirit and sp < 0: miss2['spirit'] += 1
    row = [sd, sp]
    for seq in steps[i]:
        flat = []; prev = 0; last = None
        for t, et, kd in seq:
            ti = tile_id(etag_stem[et])
            if ti < 0 or ti == last: continue
            flat += [t - prev, ti * 4 + kd]; prev = t; last = ti
        row.append(flat)
    art.append(row)
nsteps = sum(len(p) // 2 for r in art for p in r[2:])
meta = {'v': str(int(time.time())), 'w': TW, 'h': TH, 'cols': COLS, 'per': PER, 'sheets': nsheets, 'n': n_t, 'missing': dict(miss, **miss2), 'art': art}
json.dump(meta, open(os.path.join(OUT, 'art.json'), 'w'), separators=(',', ':'))
# stems.json: for each tile, the image-store name of its full-size picture (Pocket / Wallet views load those on demand)
stem_of_tile = [''] * n_t
for stem, ti in sorted(tile_of.items(), key=lambda x: (len(x[0]), x[0])):
    if ti is not None and ti >= 0 and not stem_of_tile[ti]: stem_of_tile[ti] = stem
json.dump({'v': meta['v'], 'stems': stem_of_tile}, open(os.path.join(OUT, 'stems.json'), 'w'), separators=(',', ':'))
print('steps', nsteps, 'art.json KB', os.path.getsize(os.path.join(OUT, 'art.json')) // 1024, 'missing', meta['missing'], 'secs', round(time.time() - t0))
