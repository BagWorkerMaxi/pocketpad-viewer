// Local stand-in for Vercel: serves /public and runs /api/*.js Web handlers.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
const root = new URL('../public/', import.meta.url).pathname;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json', '.glb': 'model/gltf-binary', '.usdz': 'model/vnd.usdz+zip' };
const cache = new Map();
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/w/') || url.pathname === '/w') {
      const parts = url.pathname.split('/').filter(Boolean);
      if (parts[1] === 'world') url.searchParams.set('world', parts[2] || '');
      else if (parts[1] === 'wallet') { url.searchParams.set('addr', parts[2] || ''); if (parts[3]) url.searchParams.set('card', parts[3]); }
      else if (parts[1]) { url.searchParams.set('id', parts[1]); if (parts[2]) url.searchParams.set('card', parts[2]); }
      const mod = await import('../api/share.js'), fn = mod.GET || mod[req.method];
      if (!fn) { res.writeHead(405); res.end(); return; }
      const r = await fn(new Request(url, { method: 'GET', headers: { ...req.headers, 'x-forwarded-for': req.headers['x-forwarded-for'] || req.socket.remoteAddress } }));
      res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer())); return;
    }
    const model = url.pathname.match(/^\/ar\/pocket-(\d+)\.(usdz|glb)$/);
    if (model) {
      url.pathname = '/api/arfile';
      url.searchParams.set('id', model[1]);
      url.searchParams.set('ext', model[2]);
    }
    if (url.pathname.startsWith('/api/')) {
      const name = url.pathname.slice(5).replace(/[^a-z]/g, '');
      const key = url.pathname + url.search, hit = cache.get(key);
      let r;
      const live = name === 'scores';
      if (!live && req.method === 'GET' && hit && Date.now() - hit.t < 30000) r = hit.r.clone();
      else {
        const mod = await import(`../api/${name}.js`), fn = mod[req.method];
        if (!fn) { res.writeHead(405); res.end(); return; }
        const body = req.method === 'GET' ? undefined : await new Promise((ok) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => ok(Buffer.concat(c))); });
        r = await fn(new Request(url, { method: req.method, headers: { ...req.headers, 'x-forwarded-for': req.headers['x-forwarded-for'] || req.socket.remoteAddress }, body }));
        if (!live && req.method === 'GET') cache.set(key, { t: Date.now(), r: r.clone() });
      }
      res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(Buffer.from(await r.arrayBuffer())); return;
    }
    let p = normalize(join(root, decodeURIComponent(url.pathname)));
    if (!p.startsWith(root)) throw 0;
    if ((await stat(p).catch(() => null))?.isDirectory()) p = join(p, 'index.html');
    const buf = await readFile(p).catch(() => readFile(join(root, 'index.html')));
    res.writeHead(200, { 'content-type': types[extname(p)] || 'application/octet-stream' }); res.end(buf);
  } catch (e) { res.writeHead(500); res.end(String(e)); }
}).listen(process.env.PORT || 8787, () => console.log('dev on', process.env.PORT || 8787));
