"""Build the Photo Mosaic tile atlas from the sprite atlas the snapshot already produced (public/atlas/*-day.png).
Every Pocket becomes one 32x32 tile (sprite fitted + centred, transparent background, pixel-art friendly) in a single sheet, plus
a tiny JSON of per-tile colour stats (coverage and mean sprite colour) so the page can match colours in Lab on any backdrop.
Runs after atlas.py in `npm run snapshot`. Needs only Pillow."""
import json, os
from PIL import Image
import numpy as np
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ATL = os.path.join(ROOT, 'public', 'atlas'); OUT = os.path.join(ROOT, 'public', 'mosaic'); os.makedirs(OUT, exist_ok=True)
T = 32; BOX = 30; MAXUP = 2.2; COLS = 50
man = json.load(open(os.path.join(ATL, 'manifest.json')))
sheets = {sg: Image.open(os.path.join(ATL, s['day'])).convert('RGBA') for sg, s in man['segments'].items()}
cells = {}
for sg, s in man['segments'].items():
    for pid, c in s['cells'].items(): cells[int(pid)] = (sg, c)
ids = sorted(cells)
assert len(ids) == 2500, len(ids)

def fit(im):
    bb = im.getbbox() or (0, 0, im.width, im.height); im = im.crop(bb)
    k = min(BOX / im.width, BOX / im.height, MAXUP)
    w, h = max(1, round(im.width * k)), max(1, round(im.height * k))
    # crisp pixel art: nearest to a 4x master, then area-average down; premultiply so edges don't fringe
    big = im.resize((im.width * 4, im.height * 4), Image.NEAREST)
    a = np.asarray(big).astype(np.float32); al = a[..., 3:4] / 255
    pm = Image.fromarray(np.concatenate([a[..., :3] * al, a[..., 3:4]], -1).round().astype(np.uint8), 'RGBA').resize((w, h), Image.BOX if k < 1 else Image.BILINEAR)
    p = np.asarray(pm).astype(np.float32); pa = p[..., 3:4] / 255
    rgb = np.where(pa > 0, p[..., :3] / np.maximum(pa, 1e-6), 0)
    out = np.concatenate([np.clip(rgb, 0, 255), p[..., 3:4]], -1).round().astype(np.uint8)
    a8 = out[..., 3]; out[..., 3] = np.where(a8 < 40, 0, np.where(a8 > 215, 255, a8))  # tidy faint edges
    return Image.fromarray(out, 'RGBA')

rows = -(-len(ids) // COLS)
sheet = Image.new('RGBA', (COLS * T, rows * T), (0, 0, 0, 0))
cov, rgb, stage = [], [], []
for k, pid in enumerate(ids):
    sg, (x, y, w, h, *_r) = cells[pid]; stage.append({'seed': 0, 'plant': 1, 'reveal': 2}[sg])
    sp = fit(sheets[sg].crop((x, y, x + w, y + h)))
    tile = Image.new('RGBA', (T, T), (0, 0, 0, 0)); tile.paste(sp, ((T - sp.width) // 2, (T - sp.height) // 2))
    sheet.paste(tile, ((k % COLS) * T, (k // COLS) * T))
    a = np.asarray(tile).astype(np.float64); al = a[..., 3] / 255
    c = float(al.mean()); m = (a[..., :3] * al[..., None]).sum((0, 1)) / max(al.sum(), 1e-6)
    cov.append(round(c * 255)); rgb.extend(int(round(v)) for v in m)
sheet.save(os.path.join(OUT, 'tiles.webp'), lossless=True, quality=100, method=6)  # ~1.2 MB; every current browser reads WebP
json.dump({'tile': T, 'cols': COLS, 'rows': rows, 'n': len(ids), 'ids': ids, 'cov': cov, 'rgb': rgb, 'stage': stage, 'v': man.get('v', '')}, open(os.path.join(OUT, 'tiles.json'), 'w'), separators=(',', ':'))
for f in sorted(os.listdir(OUT)): print(f, os.path.getsize(os.path.join(OUT, f)))
