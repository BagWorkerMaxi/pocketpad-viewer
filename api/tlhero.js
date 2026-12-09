// Full-size picture of one Pocket at one past stage, same-origin, for the Garden Timelapse Pocket / Wallet views.
// Pocket Pad's image store sends no CORS headers, so a cross-origin image would taint the canvas used by Record clip / Share image.
// The stem names one stored state (version, level, fresh/thirsty/wilting/critical, tier) and never changes, so cache hard.
const STEM = /^v\d+-\d+-l\d+-[a-z]+-h\d+-g[0-9a-f]+-[a-z0-9]+$/;
export async function GET(request) {
  const stem = new URL(request.url).searchParams.get('stem') || '';
  if (stem.length > 80 || !STEM.test(stem)) return new Response('bad request', { status: 400 });
  try {
    const r = await fetch('https://d2z81y6vq2f6hz.cloudfront.net/img/pocket/' + stem + '/hero.png', { headers: { 'user-agent': 'pocket-viewer timelapse (unofficial fan viewer)' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok || !(r.headers.get('content-type') || '').startsWith('image/')) return new Response('upstream ' + r.status, { status: r.status === 403 || r.status === 404 ? 404 : 502, headers: { 'cache-control': 'no-store' } });
    return new Response(await r.arrayBuffer(), { headers: { 'content-type': 'image/png', 'cache-control': 'public, max-age=31536000, s-maxage=31536000, immutable' } });
  } catch (e) {
    return new Response('upstream error', { status: 502, headers: { 'cache-control': 'no-store' } });
  }
}
