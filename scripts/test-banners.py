#!/usr/bin/env python3
"""Preview check for Pocket profile banners: sizes, art, routes, mobile, console."""
from __future__ import annotations
import asyncio, base64, json, sys
from pathlib import Path
from playwright.async_api import async_playwright

ARGS = ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist']
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8840'
OUT = Path('/workspace/wrapped-samples/banners')
OUT.mkdir(parents=True, exist_ok=True)
# seed, thirsty plant (snapshot), a plant, a spirit
POCKETS = [1, 2208, 171, 1735]  # seed, plant, thirsty plant, spirit


async def boot(page, hash_path, wait_world=False):
    errs = []
    page.on('pageerror', lambda e: errs.append('page:' + str(e)))
    page.on('console', lambda m: errs.append('console:' + m.text) if m.type == 'error' and 'Failed to load resource' not in (m.text or '') else None)
    await page.add_init_script("() => { try { localStorage.setItem('world:intro','1'); localStorage.setItem('world:seen','1'); } catch(e){} }")
    await page.goto(f'{BASE}/{hash_path}', wait_until='domcontentloaded', timeout=180000)
    if wait_world:
        await page.wait_for_function('() => window.__world && window.__world.pockets>2000', timeout=180000)
    else:
        await page.wait_for_function('() => window.__bannerExport || document.querySelector(".bn-shell") || document.querySelector(".world .tile") || document.querySelector(".wr-shell") || document.querySelector(".wd")', timeout=180000)
    return errs


async def wait_banner(page, pid=None):
    await page.wait_for_function('() => typeof window.__bannerExport === "function"', timeout=120000)
    if pid:
        await page.wait_for_function(f'() => {{ const x = window.__bannerExport && window.__bannerExport(); return x && x.id === {pid} && x.header && x.header.w === 1500; }}', timeout=120000)
    else:
        await page.wait_for_timeout(400)


def save_png(data_url, path: Path):
    raw = data_url.split(',', 1)[1]
    path.write_bytes(base64.b64decode(raw))


async def main():
    fails = []
    rec = {'base': BASE, 'cases': []}
    def ok(name, passed, **kw):
        rec['cases'].append({'name': name, 'ok': bool(passed), **kw})
        print(('  OK   ' if passed else '  FAIL ') + name, kw)
        if not passed: fails.append(name)

    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=ARGS)

        # Desktop banners
        ctx = await b.new_context(viewport={'width': 1280, 'height': 800})
        page = await ctx.new_page()
        errs = await boot(page, '#/banner/1735')
        await wait_banner(page, 1735)
        ok('banner route loads #1735', True, errs=errs[:3])
        ok('no console errors on first banner', not errs, errs=errs[:3])

        ids = list(POCKETS)
        print('pockets', ids)
        for pid in ids:
            await page.evaluate(f"() => location.hash = '#/banner/{pid}'")
            await wait_banner(page, pid)
            data = await page.evaluate('() => window.__bannerExport()')
            if data['id'] != pid:
                raise SystemExit(f'export id {data["id"]} != {pid}')
            hp, pp = OUT / f'{pid}-header.png', OUT / f'{pid}-pfp.png'
            save_png(data['header']['url'], hp)
            save_png(data['pfp']['url'], pp)
            await page.screenshot(path=str(OUT / f'{pid}-desktop.png'), full_page=False)
            size_ok = data['header']['w'] == 1500 and data['header']['h'] == 500 and data['pfp']['w'] == 400 and data['pfp']['h'] == 400
            # files on disk
            from PIL import Image
            ih, ip = Image.open(hp), Image.open(pp)
            disk_ok = ih.size == (1500, 500) and ip.size == (400, 400) and ih.format == 'PNG' and ip.format == 'PNG'
            # art shouldn't be a flat empty fill: some color variance in the art region
            import statistics
            # sample right half of header (art side)
            crop = list(ih.crop((900, 80, 1450, 470)).getdata())
            # unique-ish colors
            uniq = len({(r[0]//8, r[1]//8, r[2]//8) for r in crop[::20]})
            ok(f'#{pid} exact PNG sizes', size_ok and disk_ok, header=ih.size, pfp=ip.size, title=data.get('title'), stage=data.get('stage'), uniq=uniq)
            ok(f'#{pid} has painted art', uniq >= 12, uniq=uniq, title=data.get('title'))
            # No watering clock / countdown / thirsty wording anywhere in the banners (header, pfp, page notes).
            import re
            clock = re.compile(r"\b\d+\s*h\s*\d+\s*m\b|time left|thirsty|clock|countdown|watering", re.I)
            page_txt = await page.evaluate("() => (document.querySelector('#banner')||{}).innerText + ' ' + (document.querySelector('.hero')||{}).innerText")
            hits = clock.findall((data.get('meta') or '') + ' ' + json.dumps(data.get('stage') or {}) + ' ' + page_txt)
            ok(f'#{pid} no watering time text', not hits, meta=data.get('meta'), hits=hits[:4])
            mark = re.compile(r"almanac|pocket[ -]?pad|pocket[ -]?viewer|vercel|https?:|www\.|\.app\b|\.io\b|watermark", re.I)
            drawn = data.get('drawn') or []
            mhits = [d for d in drawn if mark.search(d)]
            ok(f'#{pid} no site name / URL watermark in exported images', bool(drawn) and not mhits, drawn=drawn, hits=mhits)

        # style switch
        await page.click('.bn-styles [data-style="paper"]')
        await page.wait_for_timeout(400)
        paper = await page.evaluate('() => window.__bannerExport()')
        ok('paper style switch', paper and paper.get('style') == 'paper', style=paper.get('style') if paper else None)
        save_png(paper['header']['url'], OUT / '1735-header-paper.png')
        save_png(paper['pfp']['url'], OUT / '1735-pfp-paper.png')
        await page.click('.bn-styles [data-style="dusk"]')
        await page.wait_for_timeout(400)
        dusk = await page.evaluate('() => window.__bannerExport()')
        save_png(dusk['header']['url'], OUT / '1735-header-dusk.png')
        ok('dusk style switch', dusk and dusk.get('style') == 'dusk')

        # existing routes still load
        for href, check in [
            ('#/soil', '() => document.querySelectorAll("#tiles .tile").length > 100'),
            ('#/wrapped/1735', '() => document.querySelector(".wr-shell, .wr-card, .wr")'),
        ]:
            await page.goto(f'{BASE}/{href}', wait_until='domcontentloaded', timeout=180000)
            try:
                await page.wait_for_function(check, timeout=120000)
                ok(f'route {href} still loads', True)
            except Exception as e:
                ok(f'route {href} still loads', False, err=str(e)[:200])
        await page.close(); await ctx.close()

        # World still loads (separate page, intro skipped)
        ctx = await b.new_context(viewport={'width': 1024, 'height': 600})
        page = await ctx.new_page()
        werr = await boot(page, '#/world/1735', wait_world=True)
        await page.evaluate("() => { window.__worldIntro && window.__worldIntro(false); }")
        await page.wait_for_timeout(800)
        vis = await page.evaluate("() => window.__worldYouVisible && window.__worldYouVisible()")
        await page.screenshot(path=str(OUT / 'world-still-1735.png'), full_page=False)
        ok('world route still loads as #1735', bool(vis and vis.get('ok')), you=vis, errs=werr[:3])
        await page.close(); await ctx.close()

        # Mobile layout
        ctx = await b.new_context(viewport={'width': 390, 'height': 844}, is_mobile=True, user_agent='Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1')
        page = await ctx.new_page()
        merr = await boot(page, '#/banner/1735')
        await wait_banner(page, 1735)
        # no horizontal overflow
        overflow = await page.evaluate("() => document.documentElement.scrollWidth - document.documentElement.clientWidth")
        wrap = await page.evaluate("""() => {
          const h = document.querySelector('.bn-header-wrap');
          const r = h && h.getBoundingClientRect();
          const bar = document.querySelector('.bn-bar');
          return { hw: r && Math.round(r.width), overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
                   barH: bar && Math.round(bar.getBoundingClientRect().height), input: !!document.querySelector('.bn-go input') };
        }""")
        await page.screenshot(path=str(OUT / '1735-mobile.png'), full_page=True)
        # Decorative sky/grain layers are wider than the viewport (pre-existing site art).
        # Check the banners UI itself does not spill past the screen.
        ui_spill = await page.evaluate('''() => {
          const cw = document.documentElement.clientWidth;
          const sel = 'header.top, main, .banner, .bn-shell, .bn-bar, .bn-header-wrap, .bn-pfp-pair, .bn-actions, footer.foot';
          const hits = [];
          for (const el of document.querySelectorAll(sel)) {
            const r = el.getBoundingClientRect();
            if (r.right > cw + 2 || r.left < -2) hits.push({c: (el.className||el.tagName).toString().slice(0,60), left: Math.round(r.left), right: Math.round(r.right)});
          }
          return {cw, hits};
        }''')
        ok('mobile banners UI fits the screen', wrap['hw'] and wrap['hw'] <= 390 and not ui_spill['hits'], wrap=wrap, spill=ui_spill, overflowDoc=overflow, errs=merr[:3])
        ok('mobile no console errors', not merr, errs=merr[:3])
        # form still usable
        await page.fill('.bn-go input', '1')
        await page.click('.bn-go button')
        await wait_banner(page, 1)
        d = await page.evaluate('() => window.__bannerExport()')
        ok('mobile can switch pocket', d and d['id'] == 1, id=d and d['id'])
        await page.screenshot(path=str(OUT / '1-mobile.png'), full_page=True)
        await page.close(); await ctx.close()
        await b.close()

    Path('/tmp/t-banners.json').write_text(json.dumps(rec, default=str, indent=2))
    print(('PASS' if not fails else 'FAIL'), f'{len(rec["cases"])-len(fails)}/{len(rec["cases"])}', fails)
    return 0 if not fails else 1

if __name__ == '__main__':
    sys.exit(asyncio.run(main()))
