#!/usr/bin/env python3
"""Regression: standing on a thirsty plot must not freeze WASD.

The plot chip once used class wd-thirst, the same class as the thirsty-plants
dialog. querySelector hit the visible chip and the key handler thought the
dialog was open, so movement keys never entered W.keys.
"""
from __future__ import annotations
import argparse, asyncio, json, sys
from pathlib import Path

from playwright.async_api import async_playwright

ARGS = ['--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader', '--ignore-gpu-blocklist']
DEFAULT_BASE = 'http://127.0.0.1:8833'
THIRSTY_ID = None  # picked from live /api/state at run time (a plot whose plants are thirsty today)
DENSE_ID = None


async def boot(page, base, pid, hour=14):
    errs = []
    page.on('pageerror', lambda e: errs.append(str(e)))
    await page.add_init_script("""() => { try { localStorage.setItem('world:intro','1'); localStorage.setItem('world:seen','1'); } catch(e){} }""")
    await page.goto(f'{base}/#/world/{pid}', wait_until='domcontentloaded', timeout=180000)
    await page.wait_for_function('() => window.__world && window.__world.pockets>2000', timeout=180000)
    await page.evaluate(f"""() => {{
      window.__worldIntro && window.__worldIntro(false);
      window.__worldHour && window.__worldHour({hour});
      window.__worldClosePops && window.__worldClosePops();
    }}""")
    await page.wait_for_timeout(400)
    await page.evaluate("() => { document.activeElement && document.activeElement.blur && document.activeElement.blur(); }")
    return errs


async def pick_thirsty(page):
    """Return (any_thirsty_plot_pocket, densest_thirsty_plot_pocket) from live state, by owner plot."""
    return await page.evaluate("""async () => {
      const DAY = 864e5, CLOCK = 3 * DAY, now = Date.now(), by = {};
      for (let i = 0; i < 5; i++) {
        const j = await (await fetch('/api/state?part=' + i)).json();
        for (const p of j.pockets) {
          if (p.d || !p.w || !p.o) continue;
          const left = Date.parse(p.w) + CLOCK - now;
          if (left < DAY * 0.9) (by[p.o.toLowerCase()] ||= []).push(p.i);
        }
      }
      const rows = Object.entries(by).sort((a, b) => b[1].length - a[1].length);
      const mid = rows.find((r) => r[1].length >= 5 && r[1].length <= 14) || rows[rows.length >> 1] || rows[0];
      return { any: mid ? mid[1][0] : null, anyN: mid ? mid[1].length : 0, dense: rows[0] ? rows[0][1][0] : null, denseN: rows[0] ? rows[0][1].length : 0 };
    }""")


async def go_plot(page, pocket_id):
    r = await page.evaluate(f"""() => {{
      window.__worldTeleport && window.__worldTeleport({pocket_id}, true);
      const at = window.__worldAt && window.__worldAt({pocket_id});
      const plots = (window.__worldPlots && window.__worldPlots()) || [];
      let c = null;
      for (const p of plots) {{
        const ids = p.ids || [];
        if (ids.includes({pocket_id})) {{ c = p; break; }}
        if (at && p.w && p.d && Math.abs(at.x - p.x) <= p.w / 2 + 0.05 && Math.abs(at.z - p.z) <= p.d / 2 + 0.05) {{ c = p; break; }}
      }}
      if (c) window.__worldGo(c.x, c.z);
      else if (at) window.__worldGo(at.x, at.z);
      window.__worldHold && window.__worldHold([]);
      document.activeElement && document.activeElement.blur && document.activeElement.blur();
      return {{ at, center: c && {{ x: c.x, z: c.z, n: c.n }} }};
    }}""")
    # headless frames are slow: wait until the plot chip really shows 'N thirsty' so we know we stand on the plot
    try:
        await page.wait_for_function("() => !!document.querySelector('.wd-plot-thirst')", timeout=25000)
    except Exception:
        pass
    return r


async def audit(page):
    return await page.evaluate("""() => {
      const w = window.__world || {};
      const pos = window.__worldPos();
      const chip = document.querySelector('.wd-plot-thirst, .wd-plot .wd-thirst, small.wd-thirst');
      const pop = document.querySelector('.wd-pop.wd-thirst');
      const firstThirst = document.querySelector('.wd-thirst');
      return {
        pid: w.pid, style: w.style, float: w.float, seed: w.seed,
        plotChip: w.plotChip, plotN: w.plotN,
        pos, keys: pos.keys, vel: pos.vel, sit: pos.sit, travel: pos.travel,
        chipText: chip && chip.textContent, chipClass: chip && chip.className,
        popHidden: pop ? pop.hidden : null,
        firstThirstClass: firstThirst && firstThirst.className,
        firstThirstHidden: firstThirst && firstThirst.hidden,
        firstIsPop: !!(firstThirst && firstThirst.classList.contains('wd-pop')),
        jsMs: w.jsMs, you: window.__worldYouVisible && window.__worldYouVisible(),
      };
    }""")


async def key_trace(page, key='KeyW', seconds=1.4, step=0.12):
    await page.evaluate("() => { document.activeElement && document.activeElement.blur && document.activeElement.blur(); window.__worldHold && window.__worldHold([]); }")
    await page.keyboard.down(key)
    tr = []
    for _ in range(int(seconds / step)):
        await page.wait_for_timeout(int(step * 1000))
        tr.append(await page.evaluate("""() => {
          const p = window.__worldPos();
          return { x: p.x, z: p.z, vel: p.vel, keys: p.keys, sit: p.sit, travel: p.travel, jsMs: (window.__world||{}).jsMs };
        }"""))
    await page.keyboard.up(key)
    await page.wait_for_timeout(60)
    return tr


def moved(tr):
    if not tr:
        return 0.0
    return ((tr[-1]['x'] - tr[0]['x']) ** 2 + (tr[-1]['z'] - tr[0]['z']) ** 2) ** 0.5


def mid_keys(tr):
    if not tr:
        return []
    return tr[len(tr) // 2].get('keys') or []


async def expect_moves(page, label, min_dist=0.4):
    before = await audit(page)
    tr = await key_trace(page)
    dist = moved(tr)
    keys = mid_keys(tr)
    ok = dist >= min_dist and 'w' in [k.lower() for k in keys]
    rec = {'label': label, 'ok': ok, 'moved': dist, 'keys': keys, 'before': before, 'trace': tr}
    print(f"  {'OK' if ok else 'FAIL'} {label}: moved={dist:.3f} keys={keys} chip={before.get('chipText')!r} first={before.get('firstThirstClass')} hidden={before.get('firstThirstHidden')}")
    return rec


async def expect_still(page, label, max_dist=0.08):
    before = await audit(page)
    tr = await key_trace(page, seconds=1.0)
    dist = moved(tr)
    keys = mid_keys(tr)
    ok = dist <= max_dist and 'w' not in [k.lower() for k in keys]
    rec = {'label': label, 'ok': ok, 'moved': dist, 'keys': keys, 'before': before}
    print(f"  {'OK' if ok else 'FAIL'} {label}: moved={dist:.3f} keys={keys} popHidden={before.get('popHidden')}")
    return rec


async def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--base', default=DEFAULT_BASE)
    ap.add_argument('--shots', default='')
    args = ap.parse_args()
    base = args.base
    shot_dir = Path(args.shots) if args.shots else None
    if shot_dir:
        shot_dir.mkdir(parents=True, exist_ok=True)

    results = {'base': base, 'cases': []}
    failed = []

    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=ARGS)
        ctx = await browser.new_context(viewport={'width': 1024, 'height': 600})
        global THIRSTY_ID, DENSE_ID
        probe = await ctx.new_page()
        await boot(probe, base, 1735, 14)
        pk = await pick_thirsty(probe)
        await probe.close()
        THIRSTY_ID, DENSE_ID = pk['any'], pk['dense']
        print('thirsty plot pocket', THIRSTY_ID, 'thirsty on it', pk['anyN'], '| densest', DENSE_ID, pk['denseN'])
        if not THIRSTY_ID:
            print('FAIL no thirsty plant found in live state'); return 1

        async def case(pid, name, hour=14, look=None, shot=None, thirsty=True, pocket=None):
            pocket = pocket or THIRSTY_ID
            page = await ctx.new_page()
            errs = await boot(page, base, pid, hour)
            if thirsty:
                await go_plot(page, pocket)
            else:
                await page.evaluate("() => { window.__worldGo(0, 14); window.__worldLook(0.36, 8, 0); }")
                await page.wait_for_timeout(250)
            if look:
                await page.evaluate(f"() => window.__worldLook({look.get('pitch', 'null')}, {look.get('dist', 'null')}, {look.get('yaw', 'null')})")
                await page.wait_for_timeout(150)
            if shot and shot_dir:
                await page.screenshot(path=str(shot_dir / shot), full_page=False)
            rec = await expect_moves(page, name)
            rec['errs'] = errs
            rec['pid'] = pid
            if shot and shot_dir:
                await page.screenshot(path=str(shot_dir / shot.replace('.png', '-holdw.png')), full_page=False)
            if errs:
                rec['ok'] = False
                print(f"  FAIL {name}: page errors {errs[:3]}")
            if thirsty:
                # chip must not be selected as the dialog
                b = rec['before']
                if b.get('chipText') and not b.get('firstIsPop'):
                    rec['ok'] = False
                    print(f"  FAIL {name}: first .wd-thirst is the chip, not the dialog")
                if not b.get('chipText'):
                    rec['ok'] = False
                    print(f"  FAIL {name}: no thirsty chip visible, so the test did not stand on a thirsty plot")
            results['cases'].append(rec)
            if not rec['ok']:
                failed.append(name)
            await page.close()
            return rec

        # #1735 Buzzix, cameras, day/night, pond control
        await case(1735, '1735-day-thirsty', 14, shot='714-after-1735-thirsty-day.png')
        await case(1735, '1735-day-south', 14, look={'pitch': 0.5, 'dist': 6, 'yaw': 3.1416}, shot='715-after-1735-thirsty-south.png')
        await case(1735, '1735-day-far', 14, look={'pitch': 0.85, 'dist': 12, 'yaw': 0}, shot='716-after-1735-thirsty-far.png')
        await case(1735, '1735-night-thirsty', 21, shot='717-after-1735-thirsty-night.png')
        await case(1735, '1735-day-pond', 14, thirsty=False, shot='718-after-1735-pond.png')

        # other floater, walker, seed
        await case(112, '112-thirsty', 14, shot='719-after-112-thirsty.png')
        await case(2208, '2208-thirsty', 14, shot='720-after-2208-thirsty.png')
        await case(2208, '2208-pond', 14, thirsty=False, shot='721-after-2208-pond.png')
        await case(1, 'seed1-thirsty', 14, shot='722-after-seed1-thirsty.png')
        await case(1, 'seed1-pond', 14, thirsty=False, shot='723-after-seed1-pond.png')
        await case(1735, '1735-dense453', 14, pocket=DENSE_ID, shot='724-after-1735-dense453.png')

        # dialog still blocks movement while open, then movement resumes
        page = await ctx.new_page()
        await boot(page, base, 1735, 14)
        await go_plot(page, THIRSTY_ID)
        opened = await page.evaluate("() => window.__worldShowThirst()")
        rec = await expect_still(page, '1735-thirst-dialog-blocks')
        rec['opened'] = opened
        if not opened:
            rec['ok'] = False
            print('  FAIL dialog did not open')
        results['cases'].append(rec)
        if not rec['ok']:
            failed.append(rec['label'])
        await page.evaluate("() => window.__worldClosePops()")
        await page.wait_for_timeout(200)
        await page.evaluate("() => { document.activeElement && document.activeElement.blur && document.activeElement.blur(); }")
        rec2 = await expect_moves(page, '1735-after-dialog-close')
        results['cases'].append(rec2)
        if not rec2['ok']:
            failed.append(rec2['label'])
        await page.close()
        await browser.close()

    results['failed'] = failed
    out = Path('/tmp/t-thirst-stuck-after.json')
    out.write_text(json.dumps(results, default=str, indent=2))
    print(('PASS' if not failed else 'FAIL') + f'  {len(results["cases"])-len(failed)}/{len(results["cases"])}  wrote {out}')
    return 0 if not failed else 1


if __name__ == '__main__':
    sys.exit(asyncio.run(main()))
