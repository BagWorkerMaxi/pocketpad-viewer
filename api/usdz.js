import { readFromPacks } from '../lib/ar-pack.js';

export async function GET(request) {
  const id = Number(new URL(request.url, 'http://n').searchParams.get('id'));
  if (!Number.isInteger(id) || id < 1 || id > 2500) {
    return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' } });
  }
  try {
    const hit = await readFromPacks('ar-usdz-', `pocket-${id}.usdz`);
    if (!hit) {
      return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' } });
    }
    return new Response(new Uint8Array(hit), {
      headers: {
        'content-type': 'model/vnd.usdz+zip',
        'content-length': String(hit.byteLength),
        'content-disposition': 'inline',
        'cache-control': 'public, max-age=86400',
        'x-content-type-options': 'nosniff',
      },
    });
  } catch (e) {
    return new Response('Model unavailable', { status: 500, headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' } });
  }
}
