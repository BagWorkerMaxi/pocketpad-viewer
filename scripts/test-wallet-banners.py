#!/usr/bin/env python3
"""Wallet banners (#/banner/0x…): sizes, layouts (few / grid / dense up to 100, best-100 + "+N more" above 100), single, empty, invalid,
styles, mobile, console, and that the single-Pocket mode still works.
Usage: test-wallet-banners.py [BASE] [OUT_DIR]"""
from __future__ import annotations
import asyncio, base64, json, re, sys, urllib.request
from collections import Counter
from pathlib import Path
from playwright.async_api import async_playwright

ARGS = ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist']
BASE = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8840'
OUT = Path(sys.argv[2] if len(sys.argv) > 2 else '/workspace/wrapped-samples/banners/wallet')
OUT.mkdir(parents=True, exist_ok=True)
IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
RAR = ['Common', 'Uncommon', 'Rare', 'Epic', 'Legendary', 'One of One']
DEAD = '0x000000000000000000000000000000000000dEaD'
SOLANA = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU'
CAP = 100  # wallet banner cap (was 30)
WALLET_INFO = re.compile(r'0x[0-9a-f]{2,}…|\b\d[\d,]*\s+(Pockets?|Plants?|Seeds?|Spirits?)\b|showing the best', re.I)
SHORT = re.compile(r'^0x[0-9a-f]{4}…[0-9a-f]{4}$')
WATER = re.compile(r"\b\d+\s*h\s*\d+\s*m\b|time left|thirsty|clock|countdown|watering", re.I)
MARK = re.compile(r"almanac|pocket[ -]?pad|pocket[ -]?viewer|vercel|https?:|www\.|\.app\b|\.io\b|watermark", re.I)
BANNED = re.compile(r"india|\bIST\b|asia|calcutta|bengaluru|bangalore|spring|summer|autumn|winter|season", re.I)


def snapshot():
    with urllib.request.urlopen(BASE + '/data/snapshot.json', timeout=60) as r:
        return json.load(r)


def pick_wallets(snap):
    names = snap['traitNames']; rar = {}
    owners = {}
    for p in snap['pockets']:
        owners.setdefault(p['o'].lower(), []).append(p['i'])
        for k, v in p.get('a', []):
            if names[k] == 'Plant rarity': rar[p['i']] = v
    by = Counter({a: len(v) for a, v in owners.items()})
    def first(pred, key=None):
        c = sorted([a for a, n in by.items() if pred(n)], key=key or (lambda a: a))
        return c[0] if c else None
    # prefer a few-Pockets wallet with a mixed stage for names, a many-Pockets wallet (>30), a mid grid, and a single
    few = first(lambda n: n == 3)
    mid = first(lambda n: 8 <= n <= 20)
    many = first(lambda n: 40 <= n <= 90, key=lambda a: -by[a])
    one = first(lambda n: n == 1)
    biggest = first(lambda n: n == max(by.values()))
    six = first(lambda n: n == 6)
    return {'few': few, 'mid': mid, 'many': many, 'one': one, 'biggest': biggest, 'six': six}, owners, rar


def save_png(url, path: Path):
    path.write_bytes(base64.b64decode(url.split(',', 1)[1]))


async def open_page(b, hash_path, mobile=False):
    kw = {'viewport': {'width': 390, 'height': 844}, 'user_agent': IPHONE, 'is_mobile': True} if mobile else {'viewport': {'width': 1280, 'height': 900}}
    ctx = await b.new_context(**kw); page = await ctx.new_page(); errs = []
    page.on('pageerror', lambda e: errs.append('page:' + str(e)[:200]))
    page.on('console', lambda m: errs.append('console:' + m.text[:200]) if m.type == 'error' and 'Failed to load resource' not in (m.text or '') else None)
    await page.goto(f'{BASE}/{hash_path}', wait_until='domcontentloaded', timeout=180000)
    return ctx, page, errs


async def wait_state(page, want):
    await page.wait_for_function(f'() => window.__bannerState && window.__bannerState.state === "{want}" && (window.__bannerState.state !== "ready" || typeof window.__bannerExport === "function")', timeout=120000)
    await page.wait_for_timeout(300)


async def main():
    fails = []; rec = []
    def ok(name, passed, **kw):
        rec.append({'name': name, 'ok': bool(passed), **kw})
        print(('  OK   ' if passed else '  FAIL ') + name, kw)
        if not passed: fails.append(name)

    snap = snapshot(); W, owners, rar = pick_wallets(snap)
    print('wallets', {k: (v, len(owners.get(v, []))) for k, v in W.items()}, 'snapshot', snap['generatedAt'])
    ok('found test wallets in snapshot', all(W.values()), wallets=W)
    ok('zero-Pocket test address is really empty', DEAD.lower() not in owners)

    from PIL import Image
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=ARGS)

        # ---- ready wallets
        for key in ('few', 'six', 'mid', 'many', 'biggest', 'one'):
            addr = W[key]; mine = owners[addr]; total = len(mine)
            ctx, page, errs = await open_page(b, f'#/banner/{addr}')
            await wait_state(page, 'ready')
            d = await page.evaluate('() => window.__bannerExport()')
            hp, pp = OUT / f'{key}-{total}-header.png', OUT / f'{key}-{total}-pfp.png'
            save_png(d['header']['url'], hp); save_png(d['pfp']['url'], pp)
            await page.screenshot(path=str(OUT / f'{key}-{total}-page.png'), full_page=True)
            ih, ip = Image.open(hp), Image.open(pp)
            ok(f'{key} ({total}): exact PNG sizes', d['header']['w'] == 1500 and d['header']['h'] == 500 and d['pfp']['w'] == 400 and d['pfp']['h'] == 400 and ih.size == (1500, 500) and ip.size == (400, 400) and ih.format == 'PNG', header=ih.size, pfp=ip.size)
            ok(f'{key} ({total}): mode and count', d['mode'] == 'wallet' and d['total'] == total, total=d['total'], expect=total)
            drawn = d.get('drawn') or []
            winfo = [t for t in drawn if WALLET_INFO.search(t)]
            ok(f'{key} ({total}): no wallet address, Pocket count or stage split drawn on the images', not winfo, drawn=drawn[:8], hits=winfo)
            ok(f'{key} ({total}): only this wallet\'s Pockets are shown', all(i in mine for i in d['shown']) and len(set(d['shown'])) == len(d['shown']), shown=d['shown'][:8])
            exp_shown = min(total, CAP)
            ok(f'{key} ({total}): shows {exp_shown}, "+N more" only past {CAP}', d['shownN'] == exp_shown and d['more'] == max(0, total - CAP) and (any(re.fullmatch(r'\+\d[\d,]* more', t) for t in d['drawn']) == (total > CAP)), shownN=d['shownN'], more=d['more'])
            lay = 'few' if exp_shown <= 6 else 'side' if exp_shown <= 30 else 'dense'
            ok(f'{key} ({total}): layout is {lay}', d.get('layout') == lay, layout=d.get('layout'), grid=d.get('grid'))
            if lay in ('side', 'dense'):
                g = d.get('grid') or {}
                ok(f'{key} ({total}): grid holds all {exp_shown} shown', g.get('tiles') == exp_shown, grid=g)
            if lay == 'dense' and exp_shown >= 90:
                g = d.get('grid') or {}
                # with the bottom-left rows kept clear of the profile-photo circle, 100 tiles need 6 rows (20 columns on the full rows)
                ok(f'{key} ({total}): dense grid of 16-20 columns on the full rows, 5-6 rows, cells about 70px', 16 <= g.get('cols') <= 20 and g.get('rows') in (5, 6) and 64 <= g.get('cell', 0) <= 76, grid=g)
            # best first: rarity desc (then stage), so no shown Pocket may be rarer-ranked below one that was left out
            shown_r = [RAR.index(rar.get(i, 'Common')) for i in d['shown']]
            if total > CAP:
                shown_r = [RAR.index(rar.get(i, 'Common')) for i in d['shown']]
                left_r = [RAR.index(rar.get(i, 'Common')) for i in mine if i not in d['shown']]
                ok(f'{key} ({total}): the best ones are shown first', shown_r == sorted(shown_r, reverse=True) and min(shown_r) >= max(left_r), top=shown_r[:6], maxLeft=max(left_r))
            else:
                ok(f'{key} ({total}): ordered best first (rarity never rises down the list)', shown_r == sorted(shown_r, reverse=True), top=shown_r[:8])
            if total <= 6:
                titles = [t for t in d['drawn'] if re.match(r'^#\d+  ·  ', t)]
                ok(f'{key} ({total}): default (toggles off) draws no Pocket names or "#id · stage"', not titles and not drawn, labels=titles, drawn=drawn[:6])
            ok(f'{key} ({total}): no watering time, no site name or URL on the images', not [t for t in d['drawn'] if WATER.search(t) or MARK.search(t)], drawn=d['drawn'])
            chrome = await page.evaluate("() => [document.querySelector('.hero')?.innerText, document.querySelector('.bn-bar')?.innerText, document.querySelector('.bn-note')?.innerText, document.querySelector('.bn-foot')?.innerText, document.querySelector('.bn-err')?.innerText].join(' ')")
            ok(f'{key} ({total}): page text has no banned wording', not BANNED.search(chrome) and not WATER.search(chrome), text=chrome[:140])
            note = await page.evaluate("() => document.querySelector('.bn-note').innerText")
            ok(f'{key} ({total}): ownership-from-daily-snapshot note', 'latest daily snapshot' in note and '((' not in note and '))' not in note and 'ownership' in note.lower(), note=note[:90])
            # downloads are wired
            href = await page.evaluate("() => [document.querySelector('[data-dl=header]').href, document.querySelector('[data-dl=pfp]').href, document.querySelector('[data-dl=header]').download, document.querySelector('[data-dl=pfp]').download]")
            ok(f'{key} ({total}): download buttons ready', href[0].startswith('blob:') and href[1].startswith('blob:') and 'wallet' in href[2] and 'wallet' in href[3], dl=href[2:])
            ok(f'{key} ({total}): no console errors', not errs, errs=errs[:3])
            if key == 'many':
                for sty in ('paper', 'dusk'):
                    await page.click(f'.bn-styles [data-style="{sty}"]')
                    await page.wait_for_function(f'() => window.__bannerExport && window.__bannerExport().style === "{sty}"', timeout=30000)
                    s = await page.evaluate('() => window.__bannerExport()')
                    save_png(s['header']['url'], OUT / f'{key}-{total}-header-{sty}.png'); save_png(s['pfp']['url'], OUT / f'{key}-{total}-pfp-{sty}.png')
                    ok(f'many: {sty} style works', s['style'] == sty and s['header']['w'] == 1500 and s['pfp']['w'] == 400)
                    sw = [t for t in (s.get('drawn') or []) if WALLET_INFO.search(t)]
                    ok(f'many: {sty} style has no wallet address, count or stage split on the images', not sw, drawn=s.get('drawn'), hits=sw)
            if key == 'few':
                # mixed-case input through the form works too
                await page.fill('.bn-go input', '0x' + addr[2:].upper())
                await page.click('.bn-go button')
                await page.wait_for_function('() => window.__bannerExport && window.__bannerExport().mode === "wallet"', timeout=60000)
                d2 = await page.evaluate('() => window.__bannerExport()')
                ok('few: upper-case address typed in the form works', d2['addr'] == addr and d2['total'] == total, addr=d2['addr'])
            await ctx.close()

        # ---- invalid + empty
        ctx, page, errs = await open_page(b, '#/banner')
        await page.wait_for_selector('.bn-go input', timeout=120000)
        for label, val, needle in [('too short 0x', '0x123', 'not valid'), ('Solana-style address', SOLANA, 'Solana'), ('words', 'hello world', 'Pocket number'), ('out of range number', '99999', 'Pocket number'), ('bad hex chars', '0x' + 'g' * 40, 'not valid')]:
            await page.fill('.bn-go input', val)
            await page.click('.bn-go button')
            await page.wait_for_timeout(500)
            msg = await page.evaluate("() => document.querySelector('.bn-err').innerText")
            vis = await page.evaluate("() => { const s = document.querySelector('.bn-stage'); return !!s && !s.hidden && s.offsetParent !== null; }")
            exp = await page.evaluate('() => !!(window.__bannerExport && window.__bannerExport())')
            ok(f'invalid input ({label}): clear message, no banner', needle.lower() in msg.lower() and not vis and not exp, msg=msg[:100])
        ok('invalid inputs: no console errors', not errs, errs=errs[:3])
        await page.screenshot(path=str(OUT / 'invalid.png'), full_page=False)
        # direct link with a junk address
        await page.goto(f'{BASE}/#/banner/0xnope', wait_until='domcontentloaded')
        await page.reload()
        await wait_state(page, 'invalid')
        msg = await page.evaluate("() => document.querySelector('.bn-err').innerText")
        ok('direct link with a bad address shows the message', 'not valid' in msg, msg=msg)
        await ctx.close()

        ctx, page, errs = await open_page(b, f'#/banner/{DEAD}')
        await wait_state(page, 'empty')
        info = await page.evaluate("() => ({ empty: document.querySelector('.bn-empty').innerText, emptyShown: !document.querySelector('.bn-empty').hidden, stageHidden: document.querySelector('.bn-stage').hidden, err: document.querySelector('.bn-err').innerText, exp: !!(window.__bannerExport && window.__bannerExport()) })")
        await page.screenshot(path=str(OUT / 'empty.png'), full_page=False)
        ok('wallet with zero Pockets: clean message, no downloads', info['emptyShown'] and info['stageHidden'] and not info['exp'] and 'No Pockets' in info['empty'] and '0x0000…dead'.lower() in info['empty'].lower(), **info)
        ok('zero Pockets: no console errors', not errs, errs=errs[:3])
        # and from empty back to a real Pocket
        await page.fill('.bn-go input', '1735'); await page.click('.bn-go button')
        await page.wait_for_function('() => window.__bannerExport && window.__bannerExport().mode === "pocket" && window.__bannerExport().id === 1735', timeout=60000)
        stage_back = await page.evaluate("() => !document.querySelector('.bn-stage').hidden && document.querySelector('.bn-empty').hidden")
        ok('empty wallet -> Pocket #1735 recovers the page', stage_back)
        await ctx.close()

        # ---- single-Pocket mode unchanged
        ctx, page, errs = await open_page(b, '#/banner/1735')
        await page.wait_for_function('() => window.__bannerExport && window.__bannerExport().id === 1735', timeout=120000)
        d = await page.evaluate('() => window.__bannerExport()')
        ok('single mode: #1735 still exports 1500×500 and 400×400', d['mode'] == 'pocket' and d['title'] == 'Buzzix' and d['header']['w'] == 1500 and d['header']['h'] == 500 and d['pfp']['w'] == 400 and d['pfp']['h'] == 400, title=d['title'])
        ok('single mode: no watering/site text on the images', not [t for t in d['drawn'] if WATER.search(t) or MARK.search(t)], drawn=d['drawn'])
        note = await page.evaluate("() => document.querySelector('.bn-note').innerText")
        ok('single mode: note is the Pocket note', 'this Pocket' in note and 'snapshot' not in note, note=note[:80])
        # single -> wallet -> single through the form
        await page.fill('.bn-go input', W['one']); await page.click('.bn-go button')
        await page.wait_for_function('() => window.__bannerExport && window.__bannerExport().mode === "wallet"', timeout=60000)
        await page.fill('.bn-go input', '#2208'); await page.click('.bn-go button')
        await page.wait_for_function('() => window.__bannerExport && window.__bannerExport().mode === "pocket" && window.__bannerExport().id === 2208', timeout=60000)
        ok('single <-> wallet switching through the form', True)
        ok('single mode: no console errors', not errs, errs=errs[:3])
        # routes + other pages still load from here
        for href, check in [('#/soil', '() => document.querySelectorAll("#tiles .tile").length > 100'), ('#/wrapped/1735', '() => document.querySelector(".wr-shell, .wr-card, .wr")'), ('#/meme/1735', '() => document.querySelector("#meme canvas")')]:
            await page.goto(f'{BASE}/{href}', wait_until='domcontentloaded', timeout=180000)
            try: await page.wait_for_function(check, timeout=120000); ok(f'route {href} still loads', True)
            except Exception as e: ok(f'route {href} still loads', False, err=str(e)[:160])
        await ctx.close()


        # ---- tiles must stay clear of X's profile-photo circle and the side strips mobile crops
        GUIDE = (207.75, 486.65, 167.25)   # dashed guide on the page
        AVATAR_OLD = (210.0, 500.0, 188.0)  # slightly larger overlap constant
        MARGIN = 12
        def rect_hits(t, c, m):
            cx, cy, r = c; r += m
            nx = min(max(cx, t['x']), t['x'] + t['w']); ny = min(max(cy, t['y']), t['y'] + t['h'])
            return (nx - cx) ** 2 + (ny - cy) ** 2 < r * r - 1e-6
        counts_by_owner = Counter(len(v) for v in owners.values())
        for want in (1, 3, 6, 17, 30, 73, 100):
            addr = next((a for a, v in sorted(owners.items()) if len(v) == want), None)
            if not addr:
                ok(f'safe zone {want}: wallet with exactly {want} Pockets exists', False); continue
            ctx, page, errs = await open_page(b, f'#/banner/{addr}')
            await wait_state(page, 'ready')
            d = await page.evaluate('() => window.__bannerExport()')
            tiles = d.get('tiles') or []
            exp_n = min(want, CAP)
            zone = [t for t in tiles if rect_hits(t, GUIDE, MARGIN) or rect_hits(t, AVATAR_OLD, MARGIN)]
            side = [t for t in tiles if t['x'] < 120 - 0.5 or t['x'] + t['w'] > 1380 + 0.5 or t['y'] < -0.5 or t['y'] + t['h'] > 500.5]
            ok(f'safe zone {want}: one tile rect per shown Pocket', len(tiles) == exp_n, tiles=len(tiles), expect=exp_n)
            ok(f'safe zone {want}: no tile touches the profile-photo circle (+{MARGIN}px)', not zone, hits=len(zone), sample=zone[:1])
            ok(f'safe zone {want}: no tile in the side strips mobile crops', not side, hits=len(side))
            ok(f'safe zone {want}: no console errors', not errs, errs=errs[:2])
            if want in (73, 100):
                print(f'   tile size at {want}:', (d.get('grid') or {}).get('cell'), 'rows', (d.get('grid') or {}).get('rowCounts'))
            await ctx.close()

        # ---- mobile
        for key in ('many', 'few'):
            ctx, page, errs = await open_page(b, f'#/banner/{W[key]}', mobile=True)
            await wait_state(page, 'ready')
            await page.screenshot(path=str(OUT / f'{key}-mobile.png'), full_page=True)
            sp = await page.evaluate('''() => { const cw = document.documentElement.clientWidth; const hits = [];
              for (const el of document.querySelectorAll('header.top, main, .banner, .bn-shell, .bn-bar, .bn-header-wrap, .bn-pfp-pair, .bn-actions, .bn-note, footer.foot')) { const r = el.getBoundingClientRect(); if (r.right > cw + 2 || r.left < -2) hits.push({c: (el.className||el.tagName).toString().slice(0,40), l: Math.round(r.left), r: Math.round(r.right)}); }
              return {cw, hits}; }''')
            ok(f'mobile {key}: wallet banner UI fits the screen', not sp['hits'], **sp)
            ok(f'mobile {key}: no console errors', not errs, errs=errs[:3])
            await ctx.close()
        await b.close()

    Path('/tmp/t-wallet-banners.json').write_text(json.dumps({'base': BASE, 'wallets': W, 'cases': rec}, default=str, indent=2))
    print(('PASS' if not fails else 'FAIL'), f'{len(rec)-len(fails)}/{len(rec)}', fails)
    return 0 if not fails else 1

if __name__ == '__main__':
    sys.exit(asyncio.run(main()))
