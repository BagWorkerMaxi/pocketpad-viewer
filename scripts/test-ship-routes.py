#!/usr/bin/env python3
"""Load key routes and report console/page errors + key element presence. Usage: test-ship-routes.py BASE"""
import asyncio, sys
from playwright.async_api import async_playwright
ARGS = ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist']
base = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8840'
IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'

async def one(b, path, check, mobile=False, wait=2500):
    kw = {'viewport': {'width': 390, 'height': 844}, 'user_agent': IPHONE, 'is_mobile': True} if mobile else {'viewport': {'width': 1280, 'height': 800}}
    ctx = await b.new_context(**kw); page = await ctx.new_page()
    errs = []
    page.on('pageerror', lambda e: errs.append('page:' + str(e)[:160]))
    page.on('console', lambda m: errs.append('console:' + m.text[:160]) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
    await page.add_init_script("() => { try { localStorage.setItem('world:intro','1'); localStorage.setItem('world:seen','1'); } catch(e){} }")
    r = await page.goto(base + path, wait_until='domcontentloaded', timeout=120000)
    ok = True
    try:
        await page.wait_for_function(check, timeout=120000)
    except Exception as e:
        ok = False
    await page.wait_for_timeout(wait)
    extra = None
    if 'world' in path:
        extra = await page.evaluate("() => { const m = window.__worldMemorial && window.__worldMemorial(); return m ? { wanted: m.wanted, on: m.on, door: !!m.door } : null; }")
    await ctx.close()
    print(('OK  ' if ok and not errs else 'FAIL'), path, {'mobile': mobile, 'status': r.status if r else None, 'loaded': ok, 'errs': errs[:3], 'memorial': extra})
    return ok and not errs

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=ARGS)
        res = []
        res.append(await one(b, '/#/soil', '() => document.querySelectorAll("#tiles .tile").length > 100'))
        res.append(await one(b, '/#/wrapped/1735', '() => !!document.querySelector(".wr-shell, .wr-card, .wr canvas")'))
        res.append(await one(b, '/#/world/1735', '() => window.__world && window.__world.pockets > 2000 && window.__world.pid === 1735'))
        res.append(await one(b, '/#/meme/1735', '() => !!document.querySelector("#meme canvas")'))
        res.append(await one(b, '/#/banner/1735', '() => typeof window.__bannerExport === "function"'))
        res.append(await one(b, '/ar-test.html', '() => !!document.querySelector("model-viewer")'))
        res.append(await one(b, '/#/soil/1735', '() => { const a = document.querySelector(".ar-room"); return a && !a.hidden; }', mobile=True))
        await b.close()
    print('ALL OK' if all(res) else 'SOME FAILED')
asyncio.run(main())
