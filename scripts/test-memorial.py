#!/usr/bin/env python3
"""Memorial regression (headless): enter/exit by gate and by Find -> Memorial,
avatar + ring + You tag visible before/during/after, movement inside, ?memorial=0."""
from __future__ import annotations
import argparse, asyncio, json, sys
from pathlib import Path
from playwright.async_api import async_playwright

ARGS = ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist']
YOU = "() => { const y = window.__worldYouVisible && window.__worldYouVisible(); const m = window.__worldMemorial && window.__worldMemorial(); return { ok: !!(y && y.ok), tag: !!(y && y.tag), ring: !!(y && y.ring), onScreen: !!(y && y.onScreen), inside: !!(m && m.inside), busy: !!(m && m.busy), fade: !!(m && m.fade) }; }"


async def boot(page, base, pid, hour=14, query=''):
    errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    page.on('console', lambda m: errs.append('console:' + m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
    await page.add_init_script("() => { try { localStorage.setItem('world:intro','1'); localStorage.setItem('world:seen','1'); } catch(e){} }")
    await page.goto(f'{base}/{query}#/world/{pid}', wait_until='domcontentloaded', timeout=180000)
    await page.wait_for_function('() => window.__world && window.__world.pockets>2000 && window.__world.pid && window.__worldMemorial', timeout=180000)
    await page.evaluate(f"() => {{ window.__worldIntro && window.__worldIntro(false); window.__worldHour({hour}); window.__worldClosePops && window.__worldClosePops(); }}")
    await page.wait_for_timeout(700)
    await page.evaluate("() => { document.activeElement && document.activeElement.blur && document.activeElement.blur(); }")
    return errs


async def sample(page, rows, tag):
    s = await page.evaluate(YOU)
    s['tag_phase'] = tag
    rows.append(s)
    return s


async def walk_until(page, key, pred_js, rows, tag, maxs=9.0, step=0.1):
    await page.keyboard.down(key)
    ok = False
    for _ in range(int(maxs / step)):
        await page.wait_for_timeout(int(step * 1000))
        await sample(page, rows, tag)
        if await page.evaluate(pred_js):
            ok = True
            break
    await page.keyboard.up(key)
    return ok


def bad(rows, allow_fade=True):
    out = []
    for r in rows:
        if r['fade'] and allow_fade:
            continue  # the black fade itself hides everything for ~0.3s by design
        if not (r['ok'] and r['tag'] and r['ring']):
            out.append(r)
    return out


async def settle(page, ms=1500):
    await page.wait_for_timeout(ms)
    await page.wait_for_function('() => !window.__worldMemorial().busy && !window.__worldMemorial().fade', timeout=15000)
    await page.wait_for_timeout(200)


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--base', default='http://127.0.0.1:8834')
    ap.add_argument('--shots', default='/workspace/wrapped-samples/world/merged-memorial')
    a = ap.parse_args()
    shots = Path(a.shots); shots.mkdir(parents=True, exist_ok=True)
    res = {'cases': []}
    fails = []

    def rec(name, ok, **kw):
        res['cases'].append({'name': name, 'ok': bool(ok), **kw})
        print(('  OK   ' if ok else '  FAIL ') + name, {k: v for k, v in kw.items() if k not in ('rows',)})
        if not ok:
            fails.append(name)

    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=ARGS)
        ctx = await b.new_context(viewport={'width': 1024, 'height': 600})

        for pid, label, hour in [(1735, 'floater1735', 14), (1735, 'floater1735-night', 21), (2208, 'walker2208', 14), (1, 'seed1', 14)]:
            page = await ctx.new_page()
            errs = await boot(page, a.base, pid, hour)
            m = await page.evaluate('() => window.__worldMemorial()')
            if not (m['wanted'] and m['on'] and m['door']):
                rec(f'{label}: memorial present', False, m=m)
                await page.close(); continue
            d, room, ex = m['door'], m['room'], m['exit']

            # --- A. via the gate: walk north into the door with real W key
            rows = []
            await page.evaluate(f"() => {{ window.__worldPlace({d['x']}, {d['z'] + 5.5}, 0); window.__worldHold([]); }}")
            await page.wait_for_timeout(500)
            await sample(page, rows, 'before-gate')
            await page.screenshot(path=str(shots / f'{label}-1-before-gate.png'))
            entered = await walk_until(page, 'KeyW', '() => window.__worldMemorial().inside', rows, 'walking-to-gate', maxs=14)
            await page.wait_for_timeout(100)
            await sample(page, rows, 'transition')
            await settle(page)
            await sample(page, rows, 'inside')
            await page.screenshot(path=str(shots / f'{label}-2-inside.png'))
            m2 = await page.evaluate('() => window.__worldMemorial()')
            rec(f'{label}: gate enter', entered and m2['inside'], pos=await page.evaluate('() => window.__worldPos()'))
            rec(f'{label}: gate enter avatar/ring/tag visible', not bad(rows), badn=len(bad(rows)), n=len(rows))

            # --- movement inside (not locked)
            p0 = await page.evaluate('() => window.__worldPos()')
            await page.keyboard.down('KeyA'); await page.wait_for_timeout(900); await page.keyboard.up('KeyA')
            p1 = await page.evaluate('() => window.__worldPos()')
            mv = ((p1['x'] - p0['x']) ** 2 + (p1['z'] - p0['z']) ** 2) ** 0.5
            rec(f'{label}: moves inside room', mv > 0.25, moved=round(mv, 2))

            # --- exit by walking into the back door (use exit coords)
            rows = []
            await page.evaluate(f"() => {{ window.__worldPlace({ex['x']}, {ex['z'] + 4.5}, 0); window.__worldHold([]); }}")
            await page.wait_for_timeout(400)
            await sample(page, rows, 'inside-before-exit')
            exited = await walk_until(page, 'KeyW', '() => !window.__worldMemorial().inside', rows, 'walking-to-exit', maxs=14)
            await sample(page, rows, 'exit-transition')
            await settle(page)
            await sample(page, rows, 'after-exit')
            await page.screenshot(path=str(shots / f'{label}-3-after-exit.png'))
            m3 = await page.evaluate('() => window.__worldMemorial()')
            rec(f'{label}: exit through door', exited and not m3['inside'])
            rec(f'{label}: exit avatar/ring/tag visible', not bad(rows), badn=len(bad(rows)), n=len(rows))
            # back in garden, movement works and we are not stuck in a re-enter loop
            await page.wait_for_timeout(1800)
            p0 = await page.evaluate('() => window.__worldPos()')
            await page.keyboard.down('KeyS'); await page.wait_for_timeout(1000); await page.keyboard.up('KeyS')
            p1 = await page.evaluate('() => window.__worldPos()')
            mv = ((p1['x'] - p0['x']) ** 2 + (p1['z'] - p0['z']) ** 2) ** 0.5
            m4 = await page.evaluate('() => window.__worldMemorial()')
            rec(f'{label}: moves in garden after exit (no re-enter loop)', mv > 0.25 and not m4['inside'], moved=round(mv, 2))

            # --- B. via Find -> Memorial
            rows = []
            await page.evaluate("() => { window.__worldGo(-60, 40); window.__worldHold([]); }")
            await page.wait_for_timeout(500)
            await sample(page, rows, 'find-before')
            await page.click('.wd-find')
            await page.wait_for_timeout(250)
            items = await page.evaluate("() => [...document.querySelectorAll('.wd-find-menu button')].map(b=>b.textContent)")
            has = 'Memorial' in items
            if has:
                await page.click('.wd-find-menu button:has-text("Memorial")')
            for _ in range(400):  # headless frames are slow (dt is capped), so wait for the flight to really end
                await page.wait_for_timeout(100)
                await sample(page, rows, 'find-travel')
                if not (await page.evaluate('() => window.__worldPos().travel')) and _ > 5:
                    break
            await settle(page, 800)
            await sample(page, rows, 'find-arrived')
            await page.screenshot(path=str(shots / f'{label}-4-find-at-gate.png'))
            pos = await page.evaluate('() => window.__worldPos()')
            m5 = await page.evaluate('() => window.__worldMemorial()')
            near = abs(pos['x'] - d['x']) < 1.5 and abs(pos['z'] - (d['z'] + 2.55)) < 1.5
            rec(f'{label}: Find menu lists Memorial', has, items=items)
            rec(f'{label}: Find->Memorial lands at the gate, not stuck', near and not m5['inside'] and not pos['travel'], pos={k: round(pos[k], 2) for k in ('x', 'z')})
            rec(f'{label}: Find->Memorial avatar/ring/tag visible', not bad(rows), badn=len(bad(rows)), n=len(rows))
            rows = []
            await page.wait_for_timeout(2500)  # headless frames are slow; let the short door cooldown pass
            entered = await walk_until(page, 'KeyW', '() => window.__worldMemorial().inside', rows, 'find-then-enter', maxs=40)
            await settle(page)
            await sample(page, rows, 'find-inside')
            rec(f'{label}: enter after Find', entered)
            rec(f'{label}: enter-after-Find avatar visible', not bad(rows), badn=len(bad(rows)), n=len(rows))
            # leave via Esc then button path
            await page.keyboard.press('Escape'); await page.wait_for_timeout(300); await settle(page, 600)
            m6 = await page.evaluate('() => window.__worldMemorial()')
            rows = []; await sample(page, rows, 'after-esc')
            rec(f'{label}: Esc leaves the memorial', not m6['inside'])
            rec(f'{label}: avatar visible after Esc exit', not bad(rows), badn=len(bad(rows)))
            await page.screenshot(path=str(shots / f'{label}-5-after-esc.png'))
            rec(f'{label}: no page errors', not errs, errs=errs[:3])
            await page.close()

        # --- ?memorial=0
        page = await ctx.new_page()
        errs = await boot(page, a.base, 1735, 14, query='?memorial=0')
        m = await page.evaluate('() => window.__worldMemorial()')
        await page.click('.wd-find'); await page.wait_for_timeout(250)
        items = await page.evaluate("() => [...document.querySelectorAll('.wd-find-menu button')].map(b=>b.textContent)")
        leg = await page.evaluate("() => { const e = document.querySelector('.wd-mem-leg'); return e ? e.hidden || getComputedStyle(e).display === 'none' : true; }")
        await page.screenshot(path=str(shots / 'memorial0-find.png'))
        rec('?memorial=0 hides the memorial', (not m['wanted']) and (not m['on']) and ('Memorial' not in items) and leg, wanted=m['wanted'], on=m['on'], items=items, legendHidden=leg)
        rec('?memorial=0 no page errors', not errs, errs=errs[:3])
        await page.close()
        await b.close()

    Path('/tmp/t-memorial.json').write_text(json.dumps(res, default=str, indent=1))
    print(('PASS' if not fails else 'FAIL'), f'{len(res["cases"]) - len(fails)}/{len(res["cases"])}', fails)
    return 0 if not fails else 1


if __name__ == '__main__':
    sys.exit(asyncio.run(main()))
