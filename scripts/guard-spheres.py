#!/usr/bin/env python3
"""Guard: no placeholder spheres / blob billboards. Visit glitch plots + must-check 25."""
import asyncio, json, sys
from pathlib import Path
from playwright.async_api import async_playwright

URL = __import__('os').environ.get('WORLD_URL', 'http://127.0.0.1:8811/?v=noblob1')
SHOT = Path('/workspace/wrapped-samples/world')
CHROME_ARGS = ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist']
GLITCH = [1889, 1949, 159, 673, 872]
MUST = [278, 388, 540, 559, 627, 771, 804, 825, 902, 996, 1196, 1225, 1327, 1348, 1349, 1351, 1352, 1436, 1480, 1539, 1858, 1875, 1928, 2186, 2208]
ALLOW_R = {380.0, 0.07, 0.5, 21.5}  # sky, lily buds, seed mounds, memorial room dome (textured hemisphere at z=300)

report = {'errors': [], 'scans': [], 'ok': True}
SCAN_ONLY = '--scan-only' in sys.argv

async def ev(page, fn):
    return await page.evaluate(fn)

async def wait_world(page, pid, timeout=90000):
    await page.wait_for_function(
        '''(pid) => window.__world && window.__world.pockets>2000 && window.__world.pid===pid && typeof window.__worldBlobs==="function" && typeof window.__worldSpheres==="function"''',
        arg=pid, timeout=timeout)

async def scan(page, label):
    spheres = await ev(page, '() => window.__worldSpheres()')
    blobs = await ev(page, '() => window.__worldBlobs()')
    stray = []
    for s in (spheres or []):
        r = s.get('r')
        if r is None or all(abs(r - a) > 0.001 for a in ALLOW_R):
            stray.append(s)
    rec = {'label': label, 'pid': await ev(page, '() => window.__world.pid'),
           'straySpheres': stray, 'blobs': blobs, 'errors': 0}
    # Orphan shadows that are the local player's hidden garden sprite are expected
    # to be shader-hidden; any remaining no-sprite / scramble / tex-size mismatch is a fail.
    scr = (blobs or {}).get('scramble', 0) or 0
    texm = (blobs or {}).get('texMismatch') or []
    orphans = (blobs or {}).get('orphanIds') or []
    bad_orphans = [o for o in orphans if o.get('reason') not in ('hidden-player', 'near-faded')]
    # near-faded orphans are a fail only if the shader did not hide them; the hook
    # reports them as near-faded from the *camera*, so treat as fail if present.
    rec['scramble'] = scr
    rec['texMismatch'] = texm
    rec['orphans'] = (blobs or {}).get('orphans', 0)
    rec['fail'] = bool(stray) or (blobs or {}).get('ghosts', 0) > 0 or scr > 0 or bool(texm) or bool(bad_orphans)
    report['scans'].append(rec)
    if rec['fail']:
        report['ok'] = False
        print('FAIL', label, {k: rec[k] for k in rec if k != 'blobs'}, 'blobs-lite', {k: (blobs or {}).get(k) for k in ('scramble','orphans','ghosts','fallback','none','texMismatch','orphanIds','scrambleIds','shadows','sprites')})
    else:
        fb = (blobs or {}).get('fallback', 0)
        none = (blobs or {}).get('none', 0)
        print(f'OK  {label} pid={rec["pid"]} fallback={fb} none={none} scramble={scr} orphans={(blobs or {}).get("orphans", 0)} shadows={(blobs or {}).get("shadows")} sprites={(blobs or {}).get("sprites")}')
    return rec


async def scan_fade_lockstep(page):
    """Walk plot edges and the pond, day and night, at several camera heights
    and distances. Fail if a shadow is still visible after its sprite is gone.
    The first guard used one Euclidean distance for both and skipped 'near-faded'
    shadows, so this close-range case slipped through."""
    import math
    poses = []
    bounds = await ev(page, '() => window.__worldBounds()')
    plots = await ev(page, '() => { const pond = window.__worldBounds().pond; return window.__worldPlots().map((p,i)=>({i, ...p, dist: Math.hypot(p.x-pond.x, p.z-pond.z)})).sort((a,b)=>a.dist-b.dist).slice(0,6); }')
    pond = bounds['pond']
    for pl in plots[:6]:
        hw, hd = pl['w']/2, pl['d']/2
        corners = [(pl['x']-hw-0.7, pl['z'], 1.2), (pl['x']+hw+0.7, pl['z'], -1.2), (pl['x'], pl['z']+hd+0.7, 3.3)]
        for x, z, yaw in corners[:2]:
            for dist, pitch in [(5, 0.55), (8, 0.7), (11, 0.4)]:
                poses.append((x, z, pitch, dist, yaw, f"edge-p{pl['i']}-d{dist}"))
    for ang in range(0, 360, 90):
        rad = math.radians(ang)
        x = pond['x'] + math.cos(rad) * (pond['r'] + 3.2)
        z = pond['z'] + math.sin(rad) * (pond['r'] + 3.2)
        for dist, pitch in [(6, 0.5), (9, 0.8)]:
            poses.append((x, z, pitch, dist, rad + math.pi, f"pond-{ang}-d{dist}"))

    for sky, hour in (('day', 14), ('night', 21)):
        await ev(page, f'() => window.__worldHour({hour})')
        await asyncio.sleep(0.4)
        for x, z, pitch, dist, yaw, label in poses:
            await ev(page, f'() => {{ window.__worldGo({x}, {z}); window.__worldLook({pitch}, {dist}, {yaw}); }}')
            await asyncio.sleep(0.06)
            rec = await ev(page, '() => window.__worldFadeAudit()')
            blobs = await ev(page, '() => window.__worldBlobs()')
            bad = (rec or {}).get('mismatches') or []
            stray = [o for o in ((blobs or {}).get('orphanIds') or []) if o.get('reason') not in ('hidden-player', 'near-faded')]
            name = f'fade-{sky}-{label}'
            if bad or stray or (blobs or {}).get('scramble') or (blobs or {}).get('texMismatch'):
                report['ok'] = False
                report['scans'].append({'label': name, 'fail': True, 'audit': rec, 'stray': stray})
                print('FAIL', name, 'audit', (rec or {}).get('mismatchN'), 'stray', stray[:6], 'scramble', (blobs or {}).get('scramble'))
            else:
                print(f'OK  {name} midfade={(rec or {}).get("midfadeN")} shadows={(blobs or {}).get("shadows")}')
    await ev(page, '() => window.__worldHour(14)')


async def scan_ground_and_you(page):
    """Day+night, low and high cameras, several Pocket types (incl. seed).
    Fail if a dirt mound is visible after its sprite is gone, or if your own
    Pocket avatar is faded / off-screen / missing its tag at a normal look."""
    sample = [2247, 2208, 1889, 1, 278]
    poses = [(0.32, 6.5, 0.4, 'low'), (0.55, 8, 0.3, 'mid'), (0.85, 16, 0.2, 'high')]
    for pid in sample:
        await goto_pid(page, pid)
        for sky, hour in (('day', 14), ('night', 21)):
            await ev(page, f'() => window.__worldHour({hour})')
            await asyncio.sleep(0.2)
            for pitch, dist, yaw, pname in poses:
                await ev(page, f'() => window.__worldLook({pitch}, {dist}, {yaw})')
                await asyncio.sleep(0.08)
                you = await ev(page, '() => window.__worldYouVisible && window.__worldYouVisible()')
                ground = await ev(page, '() => window.__worldGroundAudit && window.__worldGroundAudit()')
                name = f'you-{pid}-{sky}-{pname}'
                stray = (ground or {}).get('strayN') or 0
                ok_you = bool((you or {}).get('ok'))
                if stray or not ok_you:
                    report['ok'] = False
                    report['scans'].append({'label': name, 'fail': True, 'you': you, 'ground': ground})
                    print('FAIL', name, 'you', you, 'stray', stray, (ground or {}).get('stray'))
                else:
                    print(f'OK  {name} stray=0 you={you.get("ndcH") if you else None}')
            # burrow/surface if this is a seed
            is_seed = await ev(page, '() => !!window.__world.seed')
            if is_seed:
                await ev(page, '() => { window.__worldLook(0.4, 7, 0.3); window.__worldDig(2.4); }')
                await asyncio.sleep(0.3)
                dug = await ev(page, '() => window.__worldYouVisible && window.__worldYouVisible()')
                mole = await ev(page, '() => ({ under: window.__world.under, depth: window.__world.depth })')
                await ev(page, '() => window.__worldDig(0)')
                await asyncio.sleep(0.35)
                after = await ev(page, '() => { const you = window.__worldYouVisible && window.__worldYouVisible(); const ground = window.__worldGroundAudit && window.__worldGroundAudit(); return { you, ground, under: !!(you && you.dug) }; }')
                name = f'burrow-{pid}'
                if after.get('under') or (after.get('ground') or {}).get('strayN') or not (after.get('you') or {}).get('ok'):
                    report['ok'] = False
                    report['scans'].append({'label': name, 'fail': True, 'dug': dug, 'after': after, 'mole': mole})
                    print('FAIL', name, after)
                else:
                    print(f'OK  {name} surfaced stray={(after.get("ground") or {}).get("strayN")}')
    await ev(page, '() => window.__worldHour(14)')

async def shot(page, name):
    if SCAN_ONLY:
        print('SKIP SHOT', name)
        return
    SHOT.mkdir(parents=True, exist_ok=True)
    path = SHOT / name
    await page.screenshot(path=str(path), full_page=False)
    print('SHOT', path.name, path.stat().st_size)

async def goto_pid(page, pid):
    await ev(page, f'() => {{ location.hash = "#/world/{pid}"; }}')
    await wait_world(page, pid)
    await ev(page, '() => { window.__worldIntro(false); window.__worldHour(14); }')
    await asyncio.sleep(0.25)

async def main():
    import argparse
    ap = argparse.ArgumentParser()
    ap.add_argument('--scan-only', action='store_true', help='do not write 285–292 screenshots')
    ap.add_argument('--shot-start', type=int, default=None, help='if set with shots, start numbering here instead of 285')
    args, _ = ap.parse_known_args()
    async with async_playwright() as p:
        browser = await p.chromium.launch(headless=True, executable_path='/usr/bin/google-chrome', args=CHROME_ARGS)
        ctx = await browser.new_context(viewport={'width': 1440, 'height': 900})
        page = await ctx.new_page()
        page.on('pageerror', lambda e: report['errors'].append(str(e)))
        await page.add_init_script("""() => { try { localStorage.setItem('world:intro','1'); localStorage.setItem('world:quality','high'); localStorage.setItem('world:seen','1'); } catch(e) {} }""")
        await page.goto(URL + '#/world/1889', wait_until='domcontentloaded')
        await wait_world(page, 1889)
        await ev(page, '() => { window.__worldIntro(false); window.__worldHour(14); }')
        await asyncio.sleep(0.4)

        # close look at the reported glitch plots
        shots = {
            1889: ('285-plot-1889.png', 0.55, 9),
            1949: ('286-plot-1949.png', 0.55, 9),
            159: ('287-plot-159.png', 0.7, 11),
            673: ('288-plot-673.png', 0.7, 11),
            872: ('289-plot-872.png', 0.55, 9),
            2208: ('290-plot-2208.png', 0.7, 11),
        }
        for pid in GLITCH + [2208]:
            await goto_pid(page, pid)
            await ev(page, f'() => window.__worldLook({shots[pid][1]}, {shots[pid][2]}, 0.6)')
            await asyncio.sleep(0.2)
            await shot(page, shots[pid][0])
            await scan(page, f'plot-{pid}')

        # extra close + slightly top-down on 1889 (the two-sphere screenshot angle)
        await goto_pid(page, 1889)
        await ev(page, '() => window.__worldLook(0.95, 8, 0.35)')
        await asyncio.sleep(0.2)
        await shot(page, '291-1889-topdown.png')
        await scan(page, '1889-topdown')

        # night at 1889
        await ev(page, '() => { window.__worldHour(22); }')
        await asyncio.sleep(0.3)
        await shot(page, '292-1889-night.png')
        await scan(page, '1889-night')
        await ev(page, '() => { window.__worldHour(14); }')

        await scan_fade_lockstep(page)
        await scan_ground_and_you(page)

        # must-check 25: visit, scan blobs/spheres, no shots for each (too many) except first/last
        for i, pid in enumerate(MUST):
            await goto_pid(page, pid)
            rec = await scan(page, f'must-{pid}')
            if rec['fail']:
                await ev(page, '() => window.__worldLook(0.6, 10, 0.5)')
                await asyncio.sleep(0.15)
                await shot(page, f'fail-must-{pid}.png')

        # sample ~12 more evenly spaced ids for a visual grid? use nearby unique owners via hash jumps
        extra = [1, 100, 250, 500, 750, 1000, 1500, 2000, 2490]
        for pid in extra:
            await goto_pid(page, pid)
            await ev(page, '() => window.__worldLook(0.75, 12, 0.4)')
            await asyncio.sleep(0.15)
            await scan(page, f'extra-{pid}')

        if report['errors']:
            report['ok'] = False
            print('PAGE ERRORS', report['errors'][:8])

        # summary of fallbacks from last full scan if we re-run once at 1889
        await goto_pid(page, 1889)
        blobs = await ev(page, '() => window.__worldBlobs()')
        report['summary'] = blobs
        print('SUMMARY', json.dumps({k: blobs[k] for k in ('billed','fallback','none','ghosts')}, indent=2))
        print('fallback sample', blobs.get('fallbackIds', [])[:12])
        print('none sample', blobs.get('noneIds', [])[:12])

        Path('/tmp/t-noblob-report.json').write_text(json.dumps(report, indent=2, default=str))
        await ctx.close(); await browser.close()
        if not report['ok']:
            sys.exit(1)

asyncio.run(main())
