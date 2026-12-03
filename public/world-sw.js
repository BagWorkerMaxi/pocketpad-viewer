/* Cache only vendor JS and atlas images. Never HTML, APIs, or World scripts. */
const VER = 'world-sw-v1';
const OK = /^\/(vendor|atlas)\//;
self.addEventListener('install', (e) => { self.skipWaiting(); });
self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k.startsWith('world-sw-') && k !== VER).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  let u;
  try { u = new URL(req.url); } catch { return; }
  if (u.origin !== self.location.origin || !OK.test(u.pathname)) return;
  e.respondWith((async () => {
    const cache = await caches.open(VER);
    const hit = await cache.match(req);
    if (hit) return hit;
    const res = await fetch(req);
    if (res && res.ok) try { await cache.put(req, res.clone()); } catch {}
    return res;
  })());
});
