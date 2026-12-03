// Local stand-in for Vercel: serves /public and runs /api/*.js Web handlers.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
const root = new URL('../public/', import.meta.url).pathname;
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json' };
const cache = new Map();
createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname === '/w/world' || url.pathname.startsWith('/w/world/')) {
      const wid = url.pathname === '/w/world' ? '' : url.pathname.slice('/w/world/'.length).split('/')[0];
      url.pathname = '/api/share'; url.searchParams.set('world', wid);
    } else if (url.pathname.startsWith('/w/')) {
      url.pathname = '/api/share';
    }
    if (url.pathname.startsWith('/api/')) {
      const name = url.pathname.slice(5).replace(/[^a-z0-9-]/g, '');
      if (!name) { res.writeHead(404); res.end(); return; }
      const key = url.pathname + url.search, hit = cache.get(key);
      let r;
      const live = name === 'scores';
      if (!live && req.method === 'GET' && hit && Date.now() - hit.t < 30000) r = hit.r.clone();
      else {
        const mod = await import(`../api/${name}.js`), fn = mod[req.method] || (req.method === 'HEAD' ? mod.GET : null);
        if (!fn) { res.writeHead(405); res.end(); return; }
        const body = (req.method === 'GET' || req.method === 'HEAD') ? undefined : await new Promise((ok) => { const c = []; req.on('data', (d) => c.push(d)); req.on('end', () => ok(Buffer.concat(c))); });
        const method = req.method === 'HEAD' ? 'GET' : req.method;
        r = await fn(new Request(url, { method, headers: { ...req.headers, 'x-forwarded-for': req.headers['x-forwarded-for'] || req.socket.remoteAddress }, body }));
        if (!live && req.method === 'GET') cache.set(key, { t: Date.now(), r: r.clone() });
      }
      const headers = Object.fromEntries(r.headers);
      if (req.method === 'HEAD') { res.writeHead(r.status, headers); res.end(); return; }
      res.writeHead(r.status, headers); res.end(Buffer.from(await r.arrayBuffer())); return;
    }
    let p = normalize(join(root, decodeURIComponent(url.pathname)));
    if (!p.startsWith(root)) throw 0;
    if ((await stat(p).catch(() => null))?.isDirectory()) p = join(p, 'index.html');
    const buf = await readFile(p).catch(() => readFile(join(root, 'index.html')));
    res.writeHead(200, { 'content-type': types[extname(p)] || 'text/html; charset=utf-8' }); res.end(buf);
  } catch (e) { res.writeHead(500); res.end(String(e)); }
}).listen(process.env.PORT || 8787, () => console.log('dev on', process.env.PORT || 8787));
