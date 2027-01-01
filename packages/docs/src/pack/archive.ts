// Reads and writes plain zip archives. Reading treats the archive as
// untrusted: every size is bounded and every entry is checked.
import { DocError } from '../json.js';

interface Stream {
  readable: {
    getReader(): {
      read(): Promise<{ done: boolean; value?: Uint8Array }>;
      cancel(): Promise<void>;
    };
  };
  writable: {
    getWriter(): {
      write(b: Uint8Array): Promise<void>;
      close(): Promise<void>;
    };
  };
}
interface Platform {
  CompressionStream: new (f: string) => Stream;
  DecompressionStream: new (f: string) => Stream;
  TextEncoder: new () => { encode(s: string): Uint8Array };
  TextDecoder: new (l: string, o: object) => { decode(b: Uint8Array): string };
}
const platform = globalThis as unknown as Platform;

export const encode = (s: string): Uint8Array => new platform.TextEncoder().encode(s);

/** Text from UTF-8 bytes, or undefined when they aren't UTF-8. */
export function decode(b: Uint8Array): string | undefined {
  try {
    return new platform.TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b);
  } catch {
    return undefined;
  }
}

export const refuse = (why: string): never => {
  throw new DocError('invalid', why);
};
const broken = (): never => refuse('This zip file is damaged');

export interface ZipLimits {
  /** Bytes once unpacked. */
  bytes: number;
  files: number;
}

export interface ZipEntry {
  path: string;
  data: Uint8Array;
}

const TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(b: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = TABLE[(c ^ b[i]!) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function join(parts: Uint8Array[], size = parts.reduce((n, p) => n + p.length, 0)): Uint8Array {
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Runs bytes through a stream, stopping past `max` bytes of output. */
async function through(s: Stream, input: Uint8Array, max: number): Promise<Uint8Array> {
  const w = s.writable.getWriter();
  const r = s.readable.getReader();
  const fed = w.write(input).then(() => w.close());
  fed.catch(() => undefined);
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await r.read();
    if (done) break;
    size += value!.length;
    if (size > max) {
      r.cancel().catch(() => undefined);
      broken();
    }
    parts.push(value!);
  }
  await fed;
  return join(parts, size);
}

/** A path from an archive, checked and without a trailing slash. */
export function safePath(raw: string): string {
  const shown = JSON.stringify(raw.slice(0, 80));
  if (!raw || raw.length > 1024) refuse(`The zip holds an unusable path ${shown}`);
  if (raw.includes('\\')) refuse(`The zip holds a path with a backslash: ${shown}`);
  if (/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/u.test(raw))
    refuse(`The zip holds a path with control characters: ${shown}`);
  if (raw.startsWith('/') || /^[A-Za-z]:/u.test(raw) || raw.startsWith('~/'))
    refuse(`The zip holds an absolute path: ${shown}`);
  const parts = raw.replace(/\/$/u, '').split('/');
  if (parts.some((p) => p === '..' || /^[. ]+$/u.test(p) && p !== '.'))
    refuse(`The zip holds a path that climbs out of it: ${shown}`);
  const kept = parts.filter((p) => p !== '.');
  if (!kept.length || kept.some((p) => !p) || kept.length > 32)
    refuse(`The zip holds an unusable path ${shown}`);
  return kept.join('/');
}

interface Listed {
  path: string;
  dir: boolean;
  method: number;
  crc: number;
  packed: number;
  size: number;
  start: number;
}

/** Lists and checks every entry before anything is unpacked. */
function list(zip: Uint8Array, limits: ZipLimits): Listed[] {
  const v = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const u16 = (at: number): number => v.getUint16(at, true);
  const u32 = (at: number): number => v.getUint32(at, true);
  let end = -1;
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 65535); at--)
    if (u32(at) === 0x06054b50 && at + 22 + u16(at + 20) === zip.length) {
      end = at;
      break;
    }
  if (end < 0) refuse("This isn't a zip file");
  const count = u16(end + 10);
  const length = u32(end + 12);
  const offset = u32(end + 16);
  if (count === 0xffff || length === 0xffffffff || offset === 0xffffffff)
    refuse('This zip is too large');
  if (u16(end + 4) || u16(end + 6) || u16(end + 8) !== count)
    refuse("Split zip files can't be read");
  if (offset + length > end) broken();
  // Folders count as entries too.
  if (count > limits.files * 2) refuse(`The zip holds more than ${limits.files} files`);

  const out: Listed[] = [];
  const spans: [number, number][] = [];
  const seen = new Map<string, boolean>();
  let total = 0;
  let files = 0;
  let at = offset;
  for (let i = 0; i < count; i++) {
    if (at + 46 > offset + length || u32(at) !== 0x02014b50) broken();
    const host = u16(at + 4) >> 8;
    const flags = u16(at + 8);
    const method = u16(at + 10);
    const crc = u32(at + 16);
    const packed = u32(at + 20);
    const size = u32(at + 24);
    const nameLen = u16(at + 28);
    const extraLen = u16(at + 30);
    const noteLen = u16(at + 32);
    const attrs = u32(at + 38);
    const local = u32(at + 42);
    const next = at + 46 + nameLen + extraLen + noteLen;
    if (next > offset + length) broken();
    const nameBytes = zip.subarray(at + 46, at + 46 + nameLen);
    at = next;

    if (flags & 0x2041 || method === 99) refuse("Encrypted zip files can't be opened");
    if (packed === 0xffffffff || size === 0xffffffff || local === 0xffffffff)
      refuse('This zip is too large');
    const raw =
      decode(nameBytes) ??
      (flags & 0x800 ? broken() : Array.from(nameBytes, (c) => String.fromCharCode(c)).join(''));
    const path = raw === './' ? '' : safePath(raw);

    const mode = (attrs >>> 16) & 0xf000;
    if (mode === 0xa000) refuse(`The zip holds a link: ${path}`);
    if ((host === 3 || host === 19) && mode && mode !== 0x8000 && mode !== 0x4000)
      refuse(`The zip holds something other than a file: ${path}`);
    if (host === 0 && attrs & 0x400) refuse(`The zip holds a link: ${path}`);
    const dir = raw.endsWith('/') || mode === 0x4000;
    if (dir && size) broken();

    const key = path.normalize('NFC').toLowerCase();
    if (seen.has(key)) refuse(`The zip holds ${path} twice`);
    seen.set(key, dir);

    if (!dir && ++files > limits.files) refuse(`The zip holds more than ${limits.files} files`);
    total += size;
    if (total > limits.bytes)
      refuse(`The zip unpacks to more than ${Math.round(limits.bytes / 1048576)} MB`);
    if (method !== 0 && method !== 8) refuse(`${path} is compressed in a way that can't be read`);
    if (method === 0 && packed !== size) broken();

    if (local + 30 > offset || u32(local) !== 0x04034b50) broken();
    if (u16(local + 6) & 0x2041) refuse("Encrypted zip files can't be opened");
    if (u16(local + 8) !== method) broken();
    const localName = u16(local + 26);
    const start = local + 30 + localName + u16(local + 28);
    if (start + packed > offset || localName !== nameLen) broken();
    for (let k = 0; k < nameLen; k++) if (zip[local + 30 + k] !== nameBytes[k]) broken();
    spans.push([local, start + packed]);
    out.push({ path, dir, method, crc, packed, size, start });
  }
  spans.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < spans.length; i++) if (spans[i]![0] < spans[i - 1]![1]) broken();
  for (const key of seen.keys())
    for (let s = key.indexOf('/'); s > 0; s = key.indexOf('/', s + 1))
      if (seen.get(key.slice(0, s)) === false)
        refuse(`The zip uses ${key.slice(0, s)} as both a file and a folder`);
  return out;
}

/** Unpacks a zip. `want` chooses which files to unpack. */
export async function unzip(
  zip: Uint8Array,
  limits: ZipLimits,
  want: (path: string, size: number) => boolean = () => true,
): Promise<ZipEntry[]> {
  const out: ZipEntry[] = [];
  for (const e of list(zip, limits)) {
    if (e.dir || !want(e.path, e.size)) continue;
    const body = zip.subarray(e.start, e.start + e.packed);
    let data: Uint8Array;
    if (e.method === 0) data = body.slice();
    else
      try {
        data = await through(new platform.DecompressionStream('deflate-raw'), body, e.size);
      } catch {
        return broken();
      }
    if (data.length !== e.size || crc32(data) !== e.crc) broken();
    out.push({ path: e.path, data });
  }
  return out;
}

/** Every file an archive lists, without unpacking. */
export const zipPaths = (zip: Uint8Array, limits: ZipLimits): { path: string; size: number }[] =>
  list(zip, limits)
    .filter((e) => !e.dir)
    .map(({ path, size }) => ({ path, size }));

/** Writes a zip. The same files always give the same bytes. */
export async function zip(entries: ZipEntry[]): Promise<Uint8Array> {
  const body: Uint8Array[] = [];
  const index: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = encode(e.path);
    const crc = crc32(e.data);
    let data = e.data;
    let method = 0;
    if (data.length > 64) {
      const packed = await through(new platform.CompressionStream('deflate-raw'), data, Infinity);
      if (packed.length < data.length) [data, method] = [packed, 8];
    }
    const fill = (v: DataView, at: number): void => {
      v.setUint16(at, 20, true);
      v.setUint16(at + 2, 0x800, true);
      v.setUint16(at + 4, method, true);
      v.setUint16(at + 8, 0x21, true); // 1980-01-01
      v.setUint32(at + 10, crc, true);
      v.setUint32(at + 14, data.length, true);
      v.setUint32(at + 18, e.data.length, true);
      v.setUint16(at + 22, name.length, true);
    };
    const head = new Uint8Array(30 + name.length);
    const h = new DataView(head.buffer);
    h.setUint32(0, 0x04034b50, true);
    fill(h, 4);
    head.set(name, 30);
    const rec = new Uint8Array(46 + name.length);
    const r = new DataView(rec.buffer);
    r.setUint32(0, 0x02014b50, true);
    r.setUint16(4, (3 << 8) | 20, true);
    fill(r, 6);
    r.setUint32(38, (0o100644 << 16) >>> 0, true);
    r.setUint32(42, offset, true);
    rec.set(name, 46);
    body.push(head, data);
    index.push(rec);
    offset += head.length + data.length;
  }
  const dir = join(index);
  const end = new Uint8Array(22);
  const t = new DataView(end.buffer);
  t.setUint32(0, 0x06054b50, true);
  t.setUint16(8, entries.length, true);
  t.setUint16(10, entries.length, true);
  t.setUint32(12, dir.length, true);
  t.setUint32(16, offset, true);
  return join([...body, dir, end]);
}
