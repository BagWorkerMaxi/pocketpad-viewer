// One Pocket model, read out of the archive the deployment actually contains.
// Thousands of separate .usdz/.glb files were left out of the git deploy, and
// each request was then fetched from jsDelivr. That CDN answers with a plain
// text "50 MB" error when it falls back to the whole repository.
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EXT = {
  usdz: { type: 'model/vnd.usdz+zip', file: 'ar-usdz.zip' },
  glb: { type: 'model/gltf-binary', file: 'ar-glb.zip' },
};
const cache = new Map();

export async function GET(request) {
  const q = new URL(request.url).searchParams;
  const id = Number(q.get('id'));
  const ext = q.get('ext');
  const spec = EXT[ext];
  if (!Number.isInteger(id) || id < 1 || id > 2500 || !spec) {
    return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' } });
  }
  try {
    const hit = await readEntry(spec.file, `pocket-${id}.${ext}`);
    if (!hit) {
      return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store', 'content-type': 'text/plain; charset=utf-8' } });
    }
    return new Response(new Uint8Array(hit), {
      headers: {
        'content-type': spec.type,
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

async function readEntry(archive, name) {
  let book = cache.get(archive);
  if (!book) {
    const file = path.join(ROOT, 'packs', archive);
    const size = (await stat(file)).size;
    const fh = await open(file, 'r');
    try {
      book = { fh, size, index: await centralIndex(fh, size) };
    } catch (e) {
      await fh.close();
      throw e;
    }
    cache.set(archive, book);
  }
  const entry = book.index.get(name);
  if (!entry) return null;
  const buf = Buffer.alloc(entry.size);
  await book.fh.read(buf, 0, entry.size, entry.offset);
  return buf;
}

// ZIP central directory. Entries are stored, not deflated, so the local data
// is the model bytes.
async function centralIndex(fh, size) {
  const tailLen = Math.min(size, 22 + 65535);
  const tail = Buffer.alloc(tailLen);
  await fh.read(tail, 0, tailLen, size - tailLen);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('zip directory missing');
  const count = tail.readUInt16LE(eocd + 10);
  const dirSize = tail.readUInt32LE(eocd + 12);
  const dirOffset = tail.readUInt32LE(eocd + 16);
  const dir = Buffer.alloc(dirSize);
  await fh.read(dir, 0, dirSize, dirOffset);
  const index = new Map();
  let p = 0;
  for (let n = 0; n < count; n++) {
    if (dir.readUInt32LE(p) !== 0x02014b50) throw new Error('zip directory entry');
    const method = dir.readUInt16LE(p + 10);
    const comp = dir.readUInt32LE(p + 20);
    const nameLen = dir.readUInt16LE(p + 28);
    const extra = dir.readUInt16LE(p + 30);
    const comment = dir.readUInt16LE(p + 32);
    const local = dir.readUInt32LE(p + 42);
    const name = dir.toString('utf8', p + 46, p + 46 + nameLen);
    if (method !== 0 || comp > 8_000_000) throw new Error('unexpected zip entry');
    const head = Buffer.alloc(30);
    await fh.read(head, 0, 30, local);
    if (head.readUInt32LE(0) !== 0x04034b50) throw new Error('zip local header');
    const dataAt = local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
    index.set(name, { offset: dataAt, size: comp });
    p += 46 + nameLen + extra + comment;
  }
  return index;
}
