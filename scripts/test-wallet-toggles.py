#!/usr/bin/env python3
"""Wallet-banner text toggles ("Wallet & count", "Names & numbers"): both off by default, text only when on,
downloads match the preview, safe zone + centring for 1/3/5/6/17/73/100 in all 4 combos, PNG sizes,
single-Pocket mode unchanged (no toggles), console, mobile.
Usage: test-wallet-toggles.py [BASE] [OUT_DIR]"""
from __future__ import annotations
import asyncio, base64, json, re, sys, urllib.request
from collections import Counter
from pathlib import Path
from playwright.async_api import async_playwright

ARGS = ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist']
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8840'
OUT = Path(sys.argv[2] if len(sys.argv) > 2 else '/tmp/toggles-test'); OUT.mkdir(parents=True, exist_ok=True)
IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
FIVE = '0xcba61de1279ae21d950523530a096b29c27117d6'
GUIDE = (207.75, 486.65, 167.25); AVATAR_OLD = (210.0, 500.0, 188.0); MARGIN = 12
ADDR = re.compile(r'^0x[0-9a-f]{4}…[0-9a-f]{4}$', re.I)
COUNT = re.compile(r'^\d[\d,]*\s+Pockets?$')
SPLIT = re.compile(r'\b\d[\d,]*\s+(Plants?|Seeds?|Spirits?)\b', re.I)
IDLINE = re.compile(r'^#\d+\s+·\s+')
COMBOS = [(False, False, 'off'), (True, False, 'info'), (False, True, 'names'), (True, True, 'both')]


def rect_hits(t, c, m):
    cx, cy, r = c; r += m
    nx = min(max(cx, t['x']), t['x'] + t['w']); ny = min(max(cy, t['y']), t['y'] + t['h'])
    return (nx - cx) ** 2 + (ny - cy) ** 2 < r * r - 1e-6


async def open_page(b, hash_path, mobile=False):
    kw = {'viewport': {'width': 390, 'height': 844}, 'user_agent': IPHONE, 'is_mobile': True} if mobile else {'viewport': {'width': 1280, 'height': 1000}}
    ctx = await b.new_context(**kw); page = await ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append('page:' + str(e)[:200]))
    page.on('console', lambda m: errs.append('console:' + m.text[:200]) if m.type == 'error' and 'Failed to load resource' not in (m.text or '') else None)
    await page.goto(f'{BASE}/{hash_path}', wait_until='domcontentloaded', timeout=180000)
    return ctx, page, errs


async def ready(page):
    await page.wait_for_function('() => window.__bannerState && window.__bannerState.state === "ready" && typeof window.__bannerExport === "function"', timeout=120000)
    await page.wait_for_timeout(300)


async def set_toggles(page, info, names):
    await page.evaluate('''([i,n]) => { for (const [k,v] of [['info',i],['names',n]]) { const b=document.querySelector(`.bn-toggle[data-toggle=${k}]`); if ((b.getAttribute('aria-checked')==='true')!==!!v) b.click(); } }''', [info, names])
    await page.wait_for_timeout(350)


async def state(page):
    return await page.evaluate('''async () => {
      const e = window.__bannerExport();
      const dl = {};
      for (const k of ['header', 'pfp']) {
        const a = document.querySelector(`[data-dl=${k}]`);
        if (a && a.href.startsWith('blob:')) { const bb = await (await fetch(a.href)).blob(); dl[k] = await new Promise((r) => { const f = new FileReader(); f.onload = () => r(f.result); f.readAsDataURL(bb); }); }
      }
      const tog = [...document.querySelectorAll('.bn-toggle')].map((b) => ({ label: b.textContent.trim(), on: b.getAttribute('aria-checked') === 'true', role: b.getAttribute('role') }));
      return { drawn: e.drawn || [], tiles: e.tiles || [], grid: e.grid, header: e.header, pfp: e.pfp, dl, tog,
               groupHidden: document.querySelector('.bn-toggles')?.hidden, mode: e.mode, shown: e.shown || [] };
    }''')


def png_size(url):
    from PIL import Image
    import io
    return Image.open(io.BytesIO(base64.b64decode(url.split(',', 1)[1]))).size


async def main():
    fails = []; rec = []
    def ok(name, passed, **kw):
        rec.append({'name': name, 'ok': bool(passed), **kw})
        print(('  OK   ' if passed else '  FAIL ') + name, kw)
        if not passed: fails.append(name)

    with urllib.request.urlopen(BASE + '/data/snapshot.json', timeout=60) as r:
        snap = json.load(r)
    owners = Counter(p['o'].lower() for p in snap['pockets'])
    title = {}
    names_tr = snap['traitNames']
    for p in snap['pockets']:
        for k, v in p.get('a', []):
            if names_tr[k] in ('Plant', 'Seed', 'Spirit') or k == 1: title[p['i']] = v
    W = {n: next((a for a, c in sorted(owners.items()) if c == n), None) for n in (1, 3, 6, 17, 73, 100)}
    W[5] = FIVE
    ok('test wallets found for 1, 3, 5, 6, 17, 73, 100', all(W.values()) and owners[FIVE] == 5, wallets={k: (v, owners.get(v)) for k, v in W.items()})

    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=ARGS)

        # ---- defaults on the 5-Pocket wallet
        ctx, page, errs = await open_page(b, f'#/banner/{FIVE}')
        await ready(page)
        s = await state(page)
        ok('toggles: two switches, "Wallet & count" and "Names & numbers", shown on the wallet page',
           [t['label'] for t in s['tog']] == ['Wallet & count', 'Names & numbers'] and all(t['role'] == 'switch' for t in s['tog']) and s['groupHidden'] is False, tog=s['tog'])
        ok('toggles: both OFF by default', all(not t['on'] for t in s['tog']), tog=s['tog'])
        ok('default: no text drawn on the header or PFP (pure art)', s['drawn'] == [], drawn=s['drawn'])
        await page.screenshot(path=str(OUT / 'page-toggles-default.png'), full_page=False)

        for info, names, lab in COMBOS:
            await set_toggles(page, info, names)
            s = await state(page)
            has_addr = any(ADDR.match(t) for t in s['drawn']); has_count = any(COUNT.match(t) for t in s['drawn']); has_split = any(SPLIT.search(t) and not IDLINE.match(t) for t in s['drawn'])
            ids = [t for t in s['drawn'] if IDLINE.match(t)]
            tag = f'5-Pocket [{lab}]'
            ok(f'{tag}: toggle states match', [t['on'] for t in s['tog']] == [info, names], tog=[t['on'] for t in s['tog']])
            if info:
                ok(f'{tag}: wallet, "N Pockets" and stage split appear (header) and "N Pockets" under the PFP', has_addr and has_count and has_split and s['drawn'].count(next(t for t in s['drawn'] if COUNT.match(t))) == 2, drawn=s['drawn'])
            else:
                ok(f'{tag}: no wallet, count or stage split drawn', not has_addr and not has_count and not has_split, drawn=s['drawn'])
            if names:
                titles = [t for t in s['drawn'] if t in title.values()]
                ok(f'{tag}: "#id · stage" under each of the 5 Pockets', len(ids) == 5, ids=ids)
            else:
                ok(f'{tag}: no Pocket names or "#id · stage" drawn', not ids and not [t for t in s['drawn'] if t in title.values()], drawn=s['drawn'])
            ok(f'{tag}: header 1500x500, PFP 400x400', png_size(s['header']['url']) == (1500, 500) and png_size(s['pfp']['url']) == (400, 400))
            ok(f'{tag}: downloads match the preview', s['dl'].get('header') == s['header']['url'] and s['dl'].get('pfp') == s['pfp']['url'])
        ok('5-Pocket: no console errors', not errs, errs=errs[:3])
        await ctx.close()

        # ---- safe zone + centring, all sizes, all combos
        for n in (1, 3, 5, 6, 17, 73, 100):
            addr = W[n]
            ctx, page, errs = await open_page(b, f'#/banner/{addr}')
            await ready(page)
            for info, names, lab in COMBOS:
                await set_toggles(page, info, names)
                s = await state(page)
                tiles = s['tiles']; exp_n = min(n, 100)
                tag = f'{n} [{lab}]'
                x0 = min(t['x'] for t in tiles); x1 = max(t['x'] + t['w'] for t in tiles); cx = (x0 + x1) / 2
                zone = [t for t in tiles if rect_hits(t, GUIDE, MARGIN) or rect_hits(t, AVATAR_OLD, MARGIN)]
                side = [t for t in tiles if t['x'] < 119.5 or t['x'] + t['w'] > 1380.5 or t['y'] < -0.5 or t['y'] + t['h'] > 500.5]
                ok(f'{tag}: one tile rect per shown Pocket', len(tiles) == exp_n, tiles=len(tiles))
                ok(f'{tag}: nothing touches the profile-photo zone (+{MARGIN}px)', not zone, hits=len(zone), sample=zone[:1])
                ok(f'{tag}: nothing in the side strips', not side, hits=len(side))
                if info and n <= 30:
                    # wallet text in the left column: the art is centred in the space right of it (660-1360 -> 1010)
                    ok(f'{tag}: art centred beside the wallet text', abs(cx - 1010) <= 60, cx=round(cx, 1))
                else:
                    ok(f'{tag}: group centred across the safe width (within 60px of 750)', abs(cx - 750) <= 60, cx=round(cx, 1))
                ids = [t for t in s['drawn'] if IDLINE.match(t)]
                if n <= 6:
                    ok(f'{tag}: Pocket labels {"shown" if names else "hidden"}', (len(ids) == n) if names else not ids, ids=len(ids))
                winfo = [t for t in s['drawn'] if ADDR.match(t) or COUNT.match(t)]
                ok(f'{tag}: wallet & count {"shown" if info else "hidden"}', bool(winfo) if info else not winfo, winfo=winfo)
                ok(f'{tag}: PNG sizes', png_size(s['header']['url']) == (1500, 500) and png_size(s['pfp']['url']) == (400, 400))
            ok(f'{n}: no console errors', not errs, errs=errs[:2])
            await ctx.close()

        # ---- single-Pocket mode unchanged
        ctx, page, errs = await open_page(b, '#/banner/1735')
        await page.wait_for_function('() => window.__bannerExport && window.__bannerExport().id === 1735', timeout=120000)
        s = await state(page)
        ok('single mode: toggles hidden', s['groupHidden'] is True)
        ok('single mode: its own text still drawn', len(s['drawn']) > 0, drawn=s['drawn'][:6])
        ok('single mode: no console errors', not errs, errs=errs[:3])
        await ctx.close()

        # ---- mobile: toggles fit
        ctx, page, errs = await open_page(b, f'#/banner/{FIVE}', mobile=True)
        await ready(page)
        sp = await page.evaluate('''() => { const cw = document.documentElement.clientWidth; const hits = [];
          for (const el of document.querySelectorAll('.bn-bar, .bn-toggles, .bn-toggle, .bn-styles')) { const r = el.getBoundingClientRect(); if (r.right > cw + 2 || r.left < -2) hits.push({c: (el.className||'').toString().slice(0,40), r: Math.round(r.right)}); }
          return {cw, hits}; }''')
        ok('mobile: toggle row fits the screen', not sp['hits'], **sp)
        await page.screenshot(path=str(OUT / 'mobile-toggles.png'), full_page=False)
        ok('mobile: no console errors', not errs, errs=errs[:2])
        await ctx.close()
        await b.close()

    print(('PASS' if not fails else 'FAIL'), f'{len(rec)-len(fails)}/{len(rec)}', fails)
    return 0 if not fails else 1

if __name__ == '__main__':
    sys.exit(asyncio.run(main()))
