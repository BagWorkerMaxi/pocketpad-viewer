#!/usr/bin/env python3
"""Cross-check public/data/timeline against Pocket Pad's own /history for a sample of Pockets
(mint, hand-over, planting and death times must match to the second; owner chain must end at the snapshot owner).
Usage: test-timeline-data.py [N_RANDOM]"""
import json, random, sys, time, urllib.request, datetime as dt
from pathlib import Path
R = Path(__file__).resolve().parent.parent / 'public/data'
snap = {p['i']: p for p in json.load(open(R / 'snapshot.json'))['pockets']}
idx = json.load(open(R / 'timeline/index.json'))
def ev(i): return json.load(open(R / f'timeline/{(i-1)//idx["shard"]}.json'))[str(i)]
def iso(t): return dt.datetime.fromtimestamp(t, dt.timezone.utc).strftime('%Y-%m-%dT%H:%M:%S')
def api(i):
    req = urllib.request.Request(f'https://api.pocketpad.io/pockets/pocket/{i}/history', headers={'user-agent': 'pocket-viewer-test'})
    return json.load(urllib.request.urlopen(req))['events']
ids = [391, 112, 1235, 1, 1012] + random.Random(7).sample(range(1, 2501), int(sys.argv[1]) if len(sys.argv) > 1 else 15)
bad = 0
for i in ids:
    mine = ev(i); a = api(i); time.sleep(0.6)
    mt = [iso(e[1]) for e in mine if e[0] == 'm']
    ht = sorted(iso(e[1]) for e in mine if e[0] == 't')
    pt = sorted(iso(e[1]) for e in mine if e[0] == 's')
    dtm = [iso(e[1]) for e in mine if e[0] == 'd']
    am = [x['at'][:19] for x in a if x['kind'] == 'minted']
    ah = sorted(x['at'][:19] for x in a if x['kind'] == 'reset')
    ap = sorted(x['at'][:19] for x in a if x['kind'] == 'planted')
    ad = [x['at'][:19] for x in a if x['kind'] == 'died']
    last_owner = [e for e in mine if e[0] in ('m', 't')][-1]; lo = last_owner[2] if last_owner[0] == 'm' else last_owner[3]
    n_t_api = sum(1 for x in a if x['kind'] == 'sold') ; 
    ok = mt == am and pt == ap and dtm == ad and lo == snap[i]['o'] and set(ah) <= set(ht)
    print(i, 'OK ' if ok else 'DIFF', f'mint={len(mt)} hand={len(ht)}/reset_api={len(ah)} plant={len(pt)}/{len(ap)} died={len(dtm)}/{len(ad)} owner_matches_snapshot={lo == snap[i]["o"]}')
    if not ok:
        bad += 1; print('  mine', mt, ht[:4], pt[:4], dtm); print('  api ', am, ah[:4], ap[:4], ad)
print('bad', bad, 'of', len(ids)); sys.exit(1 if bad else 0)
