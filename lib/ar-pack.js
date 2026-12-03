// Read one stored ZIP entry from the pack parts shipped with this function.
import { open, stat, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cache = new Map();

export async function readFromPacks(prefix, name) {
  let books = cache.get(prefix);
  if (!books) {
    const dir = path.join(ROOT, 'packs');
    const files = (await readdir(dir))
      .filter((f) => f.startsWith(prefix) && f.endsWith('.zip'))
      .sort()
      .map((f) => path.join(dir, f));
    if (!files.length) throw new Error('no packs for ' + prefix);
    books = [];
    for (const file of files) {
      const size = (await stat(file)).size;
      const fh = await open(file, 'r');
      try {
        books.push({ fh, size, index: await centralIndex(fh, size) });
      } catch (e) {
        await fh.close();
        throw e;
      }
    }
    cache.set(prefix, books);
  }
  for (const book of books) {
    const entry = book.index.get(name);
    if (!entry) continue;
    const buf = Buffer.alloc(entry.size);
    await book.fh.read(buf, 0, entry.size, entry.offset);
    return buf;
  }
  return null;
}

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
