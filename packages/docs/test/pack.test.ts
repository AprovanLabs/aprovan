import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from '../src/index.js';
import { exportPack, importPack, unzip, zip, PACK_LIMITS } from '../src/pack/zip.js';

const enc = (s: string): Uint8Array => new TextEncoder().encode(s);
const make = (files: Record<string, string>): Promise<Uint8Array> =>
  zip(Object.entries(files).map(([path, t]) => ({ path, data: enc(t) })));

/** Edits the first central directory record. */
function tamper(z: Uint8Array, f: (v: DataView, at: number) => void): Uint8Array {
  const out = z.slice();
  const v = new DataView(out.buffer);
  f(v, v.getUint32(out.length - 6, true));
  return out;
}

interface Case {
  name: string;
  files: Record<string, string>;
  expect?: Record<string, unknown>;
  error?: string;
}
const cases = JSON.parse(
  readFileSync(new URL('../spec/fixtures/packages/import.json', import.meta.url), 'utf8'),
) as Case[];

describe('package fixtures', () => {
  for (const c of cases)
    it(c.name, async () => {
      const got = importPack(await make(c.files));
      if (c.error) return expect(got).rejects.toThrow(c.error);
      const r = await got;
      expect({
        folder: r.folder,
        files: r.files.map((f) => f.path),
        held: r.held,
        skipped: r.skipped.map((s) => s.path),
        leaving: r.leaving.map((l) => l.ref),
      }).toMatchObject(c.expect!);
    });
});

describe('packages', () => {
  it('round trips with fresh ids', async () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 0, 255]);
    const out = await exportPack('work/launch', [
      { path: 'work/launch/docpack.yaml', content: 'doc: 1\nid: m1\ntitle: Launch\n' },
      { path: 'work/launch/a.md', content: `---\nid: aaa\n---\n[b](bbb#top) [out](../x.md)\n${'text '.repeat(100)}` },
      { path: 'work/launch/b.md', content: '---\nid: bbb\ndata:\n  all: ../**/*.md\n---\nB\n' },
      { path: 'work/launch/c.png', content: bytes },
      { path: 'work/x.md', content: 'x' },
    ]);
    expect(out.name).toBe('launch.zip');
    expect(out.files).toBe(4);
    expect(out.leaving).toEqual([
      { from: 'work/launch/a.md', ref: '../x.md' },
      { from: 'work/launch/b.md', ref: '../**/*.md' },
    ]);
    let n = 0;
    const r = await importPack(out.zip, { newId: () => `n${++n}` });
    const at = (p: string) => r.files.find((f) => f.path === p)!.content;
    expect(r.manifest.id).toMatch(/^n/u);
    const b = parse(at('b.md') as string).meta['id'];
    expect(at('a.md')).toContain(`[b](${b}#top)`);
    expect(at('c.png')).toEqual(bytes);
  });

  it('skips what the host refuses', async () => {
    const r = await importPack(await make({ 'p/a.md': 'a', 'p/b.md': 'b', 'p/c.json': '{' }), {
      accepts: (p) => (p === 'b.md' ? 'no' : undefined),
      check: (f) => (f.path === 'c.json' ? 'bad' : undefined),
    });
    expect(r.skipped).toEqual([
      { path: 'b.md', reason: 'no' },
      { path: 'c.json', reason: 'bad' },
    ]);
    expect(r.manifest.title).toBe('p');
  });

  it('carries sheets and decks', async () => {
    const fixture = (p: string): string =>
      readFileSync(new URL(`../spec/fixtures/${p}`, import.meta.url), 'utf8');
    const r = await importPack(
      await make({
        'p/budget.sheet.yaml': fixture('sheets/budget.sheet.yaml'),
        'p/review.slides.md': fixture('slides/review.slides.md'),
      }),
      { newId: () => 'fresh1' },
    );
    expect(r.skipped).toEqual([]);
    const text = (p: string): string => r.files.find((f) => f.path === p)!.content as string;
    expect(text('budget.sheet.yaml')).toContain('id: fresh1');
    expect(text('budget.sheet.yaml')).toContain('=SUM(Costs!C:C)');
    expect(parse(text('review.slides.md')).meta['id']).toBe('fresh1');
  });

  it('refuses unsafe archives', async () => {
    const z = await make({ 'p/a.md': 'hello '.repeat(200) });
    const no = (x: Uint8Array, why: string) => expect(unzip(x, PACK_LIMITS)).rejects.toThrow(why);
    await no(enc('not a zip at all, not a zip at all'), "isn't a zip");
    await no(tamper(z, (v, at) => v.setUint32(at + 38, (0o120777 << 16) >>> 0, true)), 'link');
    await no(tamper(z, (v, at) => v.setUint16(at + 8, 1, true)), 'Encrypted');
    await no(tamper(z, (v, at) => v.setUint32(at + 24, 100 * 1048576, true)), '64 MB');
    await no(tamper(z, (v, at) => v.setUint32(at + 24, 10, true)), 'damaged');
    await no(tamper(z, (v, at) => v.setUint32(at + 16, 1, true)), 'damaged');
    await expect(unzip(await make({ a: '1', b: '2' }), { bytes: 100, files: 1 })).rejects.toThrow('more than 1');
  });
});
