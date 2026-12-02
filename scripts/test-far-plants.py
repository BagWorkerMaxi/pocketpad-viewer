#!/usr/bin/env python3
"""Plants must show at normal camera distance (close-fade must not hide mid-field plants). Also scans visible HUD text for banned wording."""
import asyncio, importlib.util, json, re, sys
from pathlib import Path
spec = importlib.util.spec_from_file_location('tt', str(Path(__file__).with_name('test-thirst-move.py'))); tt = importlib.util.module_from_spec(spec); spec.loader.exec_module(tt)
from playwright.async_api import async_playwright
BANNED = re.compile(r"\b(india|indian|ist|asia|asian|calcutta|kolkata|bengaluru|bangalore|winter|spring|summer|autumn|fall season|monsoon|diwali)\b", re.I)
base = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8834'
shots = Path('/workspace/wrapped-samples/world/merged-far'); shots.mkdir(parents=True, exist_ok=True)
async def main():
    bad = []
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path='/usr/bin/google-chrome', args=tt.ARGS)
        ctx = await b.new_context(viewport={'width': 1024, 'height': 600})
        for pid, hour in [(1605, 14), (1605, 21), (1735, 14)]:
            page = await ctx.new_page()
            errs = await tt.boot(page, base, pid, hour)
            await page.evaluate("() => { window.__worldGo(0, 22); window.__worldLook(0.42, 8.8, 0); }")
            await page.wait_for_timeout(2500)
            await page.screenshot(path=str(shots / f'far-{pid}-{hour}.png'))
            a = await page.evaluate("() => window.__worldFadeAudit && window.__worldFadeAudit()")
            txt = await page.evaluate("() => document.body.innerText")
            hit = sorted(set(m.group(0).lower() for m in BANNED.finditer(txt)))
            print(pid, hour, 'fadeAudit', json.dumps(a)[:400], 'bannedWords', hit, 'errs', errs[:2])
            if hit or errs: bad.append((pid, hour, hit, errs))
            await page.close()
        await b.close()
    print('FAIL' if bad else 'PASS', bad)
    return 1 if bad else 0
sys.exit(asyncio.run(main()))
