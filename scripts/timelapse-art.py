"""Garden Timelapse pictures: the Pocket's OWN image at each stage it went through.
Pocket Pad keeps every rendered state of a Pocket in its public image store, named by the state:
  <store>/img/pocket/v<ver>-<id>-l<level>-fresh-h<health>-<gen>-a/hero.png   (seed = level 0, plant = level 1+)
So we look up, for each Pocket: its seed picture, its plant picture for every time it was planted (the level it
reached, from the chain's wateredDays), and its spirit picture; download them once into data/heroes/ (cached),
crop the scene around the Pocket, and pack all of them into one atlas: public/timelapse/tiles.webp + art.json.
Free, no key. Probe results for finished plant periods are kept in scripts/timelapse-hero-map.json (so reruns only
look up what is new). Never invents art: a picture we cannot find is left out and counted in art.json (missing)."""
import json, os, re, sys, time, collections, urllib.request, urllib.error, io
from concurrent.futures import ThreadPoolExecutor
from PIL import Image
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TL = os.path.join(ROOT, 'public', 'data', 'timelapse.json'); RAW = os.path.join(ROOT, 'data', 'raw.json')
MAP = os.path.join(ROOT, 'scripts', 'timelapse-hero-map.json'); CACHE = os.path.join(ROOT, 'data', 'heroes'); OUT = os.path.join(ROOT, 'public', 'timelapse')
STORE = 'https://d2z81y6vq2f6hz.cloudfront.net/img/pocket'; GEN = 'g47bf0ea44817ed89'
TW, TH = 60, 48                  # tile: a 840x672 window of the 2064x672 scene, centred on the Pocket (exactly 14 scene px per tile px)
CX, WIN = 1070, 840
COLS = 64
os.makedirs(CACHE, exist_ok=True); os.makedirs(OUT, exist_ok=True)
tl = json.load(open(TL)); raw = json.load(open(RAW)); by = {p['id']: p for p in raw['pockets']}
hmap = json.load(open(MAP)) if os.path.exists(MAP) else {'seed': {}, 'plant': {}}
UA = {'user-agent': 'pocket-viewer-timelapse (unofficial fan viewer)'}

def fetch(stem):
    """Download one scene picture into the cache. True if we have it."""
    f = os.path.join(CACHE, stem + '.png')
    if os.path.exists(f) and os.path.getsize(f) > 0: return True
    for t in range(4):
        try:
            data = urllib.request.urlopen(urllib.request.Request(f'{STORE}/{stem}/hero.png', headers=UA), timeout=30).read()
            open(f + '.tmp', 'wb').write(data); os.replace(f + '.tmp', f); return True
        except urllib.error.HTTPError as e:
            if e.code in (403, 404): return False
            time.sleep(1 + t)
        except Exception: time.sleep(1 + t)
    return False
def stem_of(url): return url.split('/img/pocket/')[1].split('/')[0] if url else None
# plant level reached for a given wateredDays, learned from today's plants
wl = collections.defaultdict(collections.Counter)
for p in raw['pockets']:
    if p['dead'] or p['seed'] or not p['img'].get('hero'): continue
    m = re.search(r'-l(\d+)-', p['img']['hero']); 
    if m: wl[p['wateredDays']][int(m.group(1))] += 1
wmap = {w: c.most_common(1)[0][0] for w, c in wl.items()}
def level(w):
    if w in wmap: return wmap[w]
    lo = [k for k in sorted(wmap) if k < w]; return wmap[lo[-1]] if lo else 1
def find_seed(i):
    for v in (7, 6, 5, 4, 3):
        s = f'v{v}-{i}-l0-fresh-h0-{GEN}-a'
        if fetch(s): return s
def find_plant(i, w):
    l0 = level(w)
    for l in [l0, l0 - 1, l0 + 1, l0 - 2, l0 + 2]:
        if l < 1: continue
        for v in (7, 6, 5):
            for h in (0, 1, 2):
                s = f'v{v}-{i}-l{l}-fresh-h{h}-{GEN}-a'
                if fetch(s): return s
def job(i):
    p = by[i]; j = i - 1; o = {}
    if p['seed']: o['seed'] = stem_of(p['img'].get('hero'))
    else: o['seed'] = hmap['seed'].get(str(i)) or find_seed(i)
    plants = []
    pw = tl['pw'][j]
    for k, w in enumerate(pw):
        last = k == len(pw) - 1
        if last and not p['seed'] and not p['dead']: plants.append(stem_of(p['img'].get('hero'))); continue   # still growing: today's picture
        key = f'{i}:{k}'
        s = hmap['plant'].get(key) or find_plant(i, w)
        if s: hmap['plant'][key] = s
        plants.append(s)
    if o['seed'] and not p['seed']: hmap['seed'][str(i)] = o['seed']
    o['plants'] = plants
    o['spirit'] = stem_of(p['img'].get('hero')) if p['dead'] else None
    return i, o
t0 = time.time(); res = {}
with ThreadPoolExecutor(20) as ex:
    for n, (i, o) in enumerate(ex.map(job, range(1, len(tl['tok']) + 1))):
        res[i] = o
        if n % 250 == 0: print('looked up', n, round(time.time() - t0), 's', flush=True)
# every picture we need must be on disk (current ones too)
need = set()
for o in res.values():
    for s in [o['seed'], o['spirit']] + o['plants']:
        if s: need.add(s)
with ThreadPoolExecutor(16) as ex: ok = dict(zip(need, ex.map(fetch, need)))
json.dump(hmap, open(MAP, 'w'), separators=(',', ':'), sort_keys=True)
stems = sorted(s for s in need if ok[s]); idx = {s: k for k, s in enumerate(stems)}
rows = -(-len(stems) // COLS)
atlas = Image.new('RGB', (COLS * TW, rows * TH), (16, 10, 6))
for k, s in enumerate(stems):
    im = Image.open(os.path.join(CACHE, s + '.png')).convert('RGB')
    atlas.paste(im.crop((CX - WIN // 2, 0, CX + WIN // 2, 672)).resize((TW, TH), Image.BOX), ((k % COLS) * TW, (k // COLS) * TH))
atlas.save(os.path.join(OUT, 'tiles.webp'), lossless=True, quality=100, method=6)
art = []; missing = collections.Counter()
for i in range(1, len(tl['tok']) + 1):
    o = res[i]
    def g(s, what):
        if s and ok.get(s): return idx[s]
        if s is None and what == 'spirit': return -1
        missing[what] += 1; return -1
    art.append([g(o['seed'], 'seed'), g(o['spirit'], 'spirit')] + [g(s, 'plant') for s in o['plants']])
meta = {'v': str(int(time.time())), 'w': TW, 'h': TH, 'cols': COLS, 'n': len(stems), 'missing': dict(missing), 'art': art}
json.dump(meta, open(os.path.join(OUT, 'art.json'), 'w'), separators=(',', ':'))
print('pictures', len(stems), 'atlas', atlas.size, os.path.getsize(os.path.join(OUT, 'tiles.webp')) // 1024, 'KB', 'missing', dict(missing), 'secs', round(time.time() - t0))
