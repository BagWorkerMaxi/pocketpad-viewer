#!/usr/bin/env python3
"""Cold-cache Fast 3G load: when is the garden walkable, are plants visible. Usage: test-load-3g.py BASE [pid]"""
import asyncio, json, sys, time
from pathlib import Path
from playwright.async_api import async_playwright
ARGS = ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist']
base = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8834'
pid = sys.argv[2] if len(sys.argv) > 2 else '1605'
shots = Path('/workspace/wrapped-samples/world/merged-3g'); shots.mkdir(parents=True, exist_ok=True)

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=ARGS)
        ctx = await b.new_context(viewport={'width': 1024, 'height': 600})
        page = await ctx.new_page()
        errs = []
        page.on('pageerror', lambda e: errs.append(str(e)))
        page.on('console', lambda m: errs.append('console:' + m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
        cdp = await ctx.new_cdp_session(page)
        await cdp.send('Network.enable'); await cdp.send('Network.setCacheDisabled', {'cacheDisabled': True})
        await cdp.send('Network.emulateNetworkConditions', {'offline': False, 'latency': 562, 'downloadThroughput': int(1.6e6 / 8 * 0.9), 'uploadThroughput': int(750e3 / 8 * 0.9)})
        await page.add_init_script("() => { try { localStorage.setItem('world:intro','1'); localStorage.setItem('world:seen','1'); } catch(e){} }")
        t0 = time.time()
        await page.goto(f'{base}/#/world/{pid}', wait_until='commit')
        walk = None; rows = []
        for i in range(60):
            await page.wait_for_timeout(1000)
            t = time.time() - t0
            st = await page.evaluate("() => { const w = window.__world; if (!w) return null; return { pockets: w.pockets, pid: w.pid, intro: !!(window.__worldPos && window.__worldPos().intro), boot: !!document.querySelector('.wd-boot:not([hidden])'), load: (document.querySelector('.wd-load:not([hidden]) span')||{}).textContent || null }; }")
            rows.append((round(t, 1), st))
            if t in (5,) or int(t) in (5, 10, 15, 20, 30):
                await page.screenshot(path=str(shots / f'3g-{pid}-{int(t)}s.png'))
            if st and st['pockets'] > 2000 and walk is None:
                # try a real key press
                await page.evaluate("() => { document.activeElement && document.activeElement.blur && document.activeElement.blur(); window.__worldHold([]); }")
                await page.keyboard.press('KeyW')  # a key skips the opening reveal
                await page.wait_for_timeout(600)
                p0 = await page.evaluate('() => window.__worldPos()')
                await page.keyboard.down('KeyW'); await page.wait_for_timeout(1500); await page.keyboard.up('KeyW')
                p1 = await page.evaluate('() => window.__worldPos()')
                mv = ((p1['x'] - p0['x']) ** 2 + (p1['z'] - p0['z']) ** 2) ** 0.5
                if mv > 0.2:
                    walk = round(t, 1)
                    await page.screenshot(path=str(shots / f'3g-{pid}-walkable.png'))
                    break
        y = await page.evaluate("() => window.__worldYouVisible && window.__worldYouVisible()")
        for r in rows[::3]: print(r)
        print('WALKABLE_AT_S', walk, 'you', y, 'errs', errs[:3])
        await b.close()
asyncio.run(main())
