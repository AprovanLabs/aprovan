import { createHash } from 'node:crypto';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { snapshot } from '../src/data/index.js';
import {
  createPath,
  EXTENSION_RUNTIME,
  exportName,
  fromBase64,
  fromTemplate,
  prepareView,
  readExtension,
  readManifest,
  toBase64,
  viewCalls,
  viewFor,
  writeMeta,
  type DocsClient,
  type Exported,
} from '../src/extensions/index.js';
import { parse } from '../src/index.js';

const raw = {
  api: 1,
  name: 'demo',
  title: 'Demo',
  version: '1.0.0',
  views: [
    {
      id: 'main',
      label: 'Demo',
      requires: ['demo'],
      reads: { pages: { files: '**/*.md' } },
    },
  ],
  writes: ['demo', 'data'],
  images: ['demo.cover'],
  creates: true,
  exports: [{ id: 'md', label: 'Markdown', type: 'text/markdown' }],
  templates: [
    {
      id: 'new',
      label: 'New',
      open: 'README.md',
      files: { 'README.md': '---\ntitle: "{{title}}"\ndemo: {}\n---\n' },
    },
  ],
};
const m = readManifest(raw);

describe('manifests', () => {
  it('reads a bundle and hashes it', () => {
    const src = JSON.stringify({ manifest: raw, code: 'x' });
    expect(readExtension(src).hash).toBe(
      createHash('sha256').update(src).digest('hex'),
    );
  });
  it('refuses code a frame would alter', () => {
    expect(() =>
      readExtension(JSON.stringify({ manifest: raw, code: '/<!--/' })),
    ).toThrow(/x3c/u);
  });
  it('refuses what reaches too far', () => {
    const bad = (o: object) => () => readManifest({ ...raw, ...o });
    expect(bad({ writes: ['id'] })).toThrow();
    expect(
      bad({ exports: [{ id: 'h', label: 'H', type: 'text/html' }] }),
    ).toThrow();
    for (const files of ['../*.md', '/*.md', '%2e%2e/*.md', '{a,..}/x.md'])
      expect(
        bad({
          views: [
            { id: 'v', label: 'V', requires: ['k'], reads: { q: { files } } },
          ],
        }),
      ).toThrow();
    expect(
      bad({
        templates: [
          { id: 't', label: 'T', open: '../a.md', files: { '../a.md': '' } },
        ],
      }),
    ).toThrow();
  });
  it('matches views and fills templates', () => {
    expect(viewFor(m, 'a.md', { demo: {} })?.id).toBe('main');
    expect(viewFor(m, 'a.md', {})).toBe(undefined);
    const t = fromTemplate(m.templates[0]!, 'x', 'A: "B"');
    expect(t.open).toBe('x/README.md');
    expect(parse(t.files[0]!.text).meta['title']).toBe('A: "B"');
  });
});

describe('views', () => {
  const files = snapshot({
    'b/index.md': '---\ndemo: { cover: c.png }\n---\n',
    'b/p/1.md': '![x](../i.png)',
    'b/c.png': '',
    'b/i.png': '',
    'b/other.png': '',
    'secret.md': 'no',
  });
  const p = prepareView(m, m.views[0]!, 'b/index.md', files, true);
  it('grants only what was read and shown', () => {
    expect(p.grant.files).toEqual({ 'p/1.md': 'b/p/1.md' });
    expect(p.grant.images).toEqual({ 'c.png': 'b/c.png', 'i.png': 'b/i.png' });
  });
  it('limits writes', () => {
    const out = writeMeta(m, p.input.content, {
      demo: { cover: 'i.png' },
      data: { pages: { files: 'p/*.md' } },
    });
    expect(parse(out).meta).toEqual({
      demo: { cover: 'i.png' },
      data: { pages: { files: 'p/*.md' } },
    });
    expect(() => writeMeta(m, out, { title: 'x' })).toThrow();
    expect(() =>
      writeMeta(m, out, { data: { pages: '../secret.md' } }),
    ).toThrow();
    expect(createPath(m, p.grant, 'p/2.md')).toBe('b/p/2.md');
    expect(() => createPath(m, p.grant, '../2.md')).toThrow();
    expect(() => createPath(m, p.grant, 'x.tsx')).toThrow();
  });
});

describe('calls', () => {
  const setup = (active = true) => {
    const saved: Exported[] = [];
    const calls = viewCalls({
      manifest: m,
      active: () => active,
      read: async (refs) => Object.fromEntries(refs.map((r) => [r, r])),
      media: async () => ({ type: 'image/png', base64: 'AQID' }),
      open: () => undefined,
      save: (f) => void saved.push(f),
    });
    const rt = {
      modules: {} as Record<string, DocsClient>,
      call: (_n: string, op: string, a: object) =>
        calls(op, JSON.parse(JSON.stringify(a))),
    };
    vm.runInNewContext(EXTENSION_RUNTIME, {
      window: { __patchwork: rt },
      btoa,
      atob,
      TextEncoder,
      Uint8Array,
    });
    return { saved, docs: rt.modules['docs']!, calls };
  };
  it('carries exports in pieces', async () => {
    const { saved, docs } = setup();
    const big = 'x'.repeat(900_000);
    await docs.export('md', '../My: book', () => big);
    expect(saved[0]!.name).toBe('My book.md');
    expect(saved[0]!.bytes.length).toBe(big.length);
    expect([...(await docs.media('a')).bytes]).toEqual([1, 2, 3]);
  });
  it('needs a click to act', async () => {
    const { docs, calls } = setup(false);
    await expect(docs.open('a')).rejects.toThrow(/click/);
    await expect(docs.export('md', 'a', () => 'x')).rejects.toThrow(/click/);
    await expect(
      calls('export', { id: 'md', data: '', last: true }),
    ).rejects.toThrow();
    expect(
      Object.keys(
        await docs.read(Array.from({ length: 250 }, (_, i) => `${i}`)),
      ),
    ).toHaveLength(250);
  });
  it('encodes base64', () => {
    for (const n of [0, 1, 2, 3, 10000]) {
      const b = Uint8Array.from({ length: n }, (_, i) => i * 7);
      expect(toBase64(b)).toBe(Buffer.from(b).toString('base64'));
      expect(fromBase64(toBase64(b))).toEqual(b);
    }
    expect(exportName('', 'application/epub+zip')).toBe('export.epub');
  });
});
