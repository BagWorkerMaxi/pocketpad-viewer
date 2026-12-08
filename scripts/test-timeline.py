#!/usr/bin/env python3
"""Growth timeline UI check: desktop + mobile screenshots, console errors, no India/season wording, drawer link.
Usage: test-timeline.py [BASE] [OUT_DIR]"""
import asyncio, re, sys
from pathlib import Path
from playwright.async_api import async_playwright
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8850'
OUT = Path(sys.argv[2] if len(sys.argv) > 2 else '/workspace/wrapped-samples/timeline'); OUT.mkdir(parents=True, exist_ok=True)
CASES = [(1, 'seed'), (2136, 'seed-6-owners'), (391, 'plant'), (383, 'plant-9-owners'), (112, 'spirit'), (986, 'spirit-5-owners')]
BAD = re.compile(r'india|\bist\b|asia|calcutta|bengaluru|bangalore|winter|summer|autumn|spring|season', re.I)
IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
async def main():
    fails = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
        for name, vp, ua in (('desktop', {'width': 1280, 'height': 900}, None), ('mobile', {'width': 390, 'height': 844}, IPHONE)):
            ctx = await b.new_context(viewport=vp, user_agent=ua, device_scale_factor=2 if name == 'mobile' else 1)
            pg = await ctx.new_page(); errs = []
            pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' and 'api.pocketpad.io' not in m.text and 'ERR_' not in m.text and '429' not in m.text else None)
            pg.on('pageerror', lambda e: errs.append(str(e)))
            for pid, label in CASES:
                await pg.goto(f'{BASE}/#/timeline/{pid}'); await pg.reload()
                await pg.wait_for_selector('.tl-card', timeout=20000); await pg.wait_for_timeout(500)
                txt = await pg.inner_text('#timeline')
                h = await pg.evaluate("(()=>{const W=document.documentElement.clientWidth;return Math.max(0,...[...document.querySelectorAll('#timeline, #timeline *')].map(e=>Math.ceil(e.getBoundingClientRect().right-W)))})()")
                rows = await pg.locator('.tl-row').count(); chaps = await pg.locator('.tl-chap').count()
                print(name, pid, label, 'rows', rows, 'chapters', chaps, 'hscroll', h)
                if h > 1: fails.append(f'{name} {pid} horizontal overflow {h}')
                if BAD.search(txt): fails.append(f'{name} {pid} wording: {BAD.search(txt).group(0)}')
                if f'Pocket #{pid}' not in txt: fails.append(f'{name} {pid} missing title')
                await pg.screenshot(path=str(OUT / f'{name}-{pid}-{label}.png'), full_page=True)
            # form + bad input + route out + drawer link
            await pg.goto(f'{BASE}/#/timeline'); await pg.wait_for_selector('.tl-go')
            await pg.fill('.tl-go input', '99999'); await pg.click('.tl-go button')
            if 'from 1 to 2500' not in await pg.inner_text('.tl-err'): fails.append(f'{name} bad input message')
            await pg.fill('.tl-go input', '#391'); await pg.click('.tl-go button'); await pg.wait_for_selector('.tl-card')
            if '#/timeline/391' not in pg.url: fails.append(f'{name} submit route')
            await pg.goto(f'{BASE}/#/garden/391'); await pg.wait_for_selector('#drawer.on', timeout=15000)
            link = pg.locator('#dBody a[href="#/timeline/391"]')
            if await link.count() != 1: fails.append(f'{name} drawer link missing')
            else:
                await link.click(); await pg.wait_for_selector('.tl-card')
                if await pg.locator('#drawer.on').count(): fails.append(f'{name} drawer still open')
            await pg.goto(f'{BASE}/#/banner'); await pg.wait_for_timeout(800)
            if await pg.locator('#timeline:visible').count(): fails.append(f'{name} timeline visible after leaving')
            if await pg.evaluate("document.body.classList.contains('tl-on')"): fails.append(f'{name} tl-on stuck')
            if errs: fails.append(f'{name} console: {errs[:3]}')
            await ctx.close()
        await b.close()
    print('FAILS' if fails else 'ALL OK', fails)
    sys.exit(1 if fails else 0)
asyncio.run(main())
