import { describe, expect, it } from 'vitest';
import {
  affects,
  load,
  loadFrom,
  natural,
  query,
  readData,
  select,
  snapshot,
} from '../src/data/index.js';
import {
  boundRef,
  followMoves,
  merge,
  refsOf,
  setSource,
  sourcesOf,
  toPlain,
  updateProps,
  validate,
  type Props,
} from '../src/index.js';

const doc = (head: string, body = ''): string => `---\n${head}\n---\n\n${body}`;
const paths = (v: unknown): string[] =>
  (v as Props[]).map((r) => r['path'] as string);

describe('reading data', () => {
  it('reads JSON, YAML, and several documents', () => {
    expect(readData('a.json', '[1]')).toEqual([1]);
    expect(readData('a.yml', 'd: 2026-01-02')).toEqual({ d: '2026-01-02' });
    expect(readData('a.yaml', 'a: 1\n---\nb: 2')).toEqual([{ a: 1 }, { b: 2 }]);
    expect(readData('a.yaml', '')).toBe(null);
    expect(() => readData('a.json', '{')).toThrow(/can't be read/);
  });
  it('selects with pointers', () => {
    const v = { 'a/b': [1, { '~': 2 }] };
    expect(select(v, '/a~1b/1/~0')).toBe(2);
    expect(select(v, '/a~1b/9')).toBe(undefined);
    expect(select(v, '/toString')).toBe(undefined);
  });
  it('sorts naturally', () => {
    expect(['b10', 'B2', 'a', 'b1'].sort(natural)).toEqual([
      'a',
      'b1',
      'B2',
      'b10',
    ]);
  });
});

describe('sources', () => {
  it('leaves foreign data alone', () => {
    const src = doc('data:\n  x: host:x\n  n: 4\n  o: { a: 1 }\n  ok: a.json');
    expect(sourcesOf(src)).toEqual({ ok: 'a.json' });
    expect(validate(src)).toEqual([]);
  });
  it('reports clashes and knows declared names', () => {
    const src = doc(
      'state:\n  a: { default: 1 }\ndata:\n  a: a.json\n  b: b.json',
      '{{b.x}} :var{name="b.x"}',
    );
    expect(validate(src).map((p) => p.message)).toEqual([
      'data.a is already a variable in state',
    ]);
  });
  it('sets and removes one entry', () => {
    const one = setSource('# Hi\n', 'a', 'a.json');
    const two = setSource(one, 'b', { files: 'x/*.md', order: ["x/Ann's.md"] });
    expect(sourcesOf(two)).toEqual({
      a: 'a.json',
      b: { files: 'x/*.md', order: ["x/Ann's.md"] },
    });
    expect(setSource(setSource(two, 'a', null), 'b', null)).toBe('# Hi\n');
  });
  it('merges per entry', () => {
    const base = doc('data:\n  a: a.json\n  b: b.json');
    const m = merge(
      base,
      base.replace('a.json', 'c.json'),
      base.replace('b.json', 'd.json'),
    );
    expect(m.conflicts).toEqual([]);
    expect(sourcesOf(m.text)).toEqual({ a: 'c.json', b: 'd.json' });
  });
  it('follows moves', () => {
    const src = doc(
      "data:\n  a: ../s.yaml#/x\n  b:\n    files: [ch/**/*.md, 'One Two.md']\n    order: [ch/1.md]",
    );
    expect(refsOf(src).map((r) => r.ref)).toEqual([
      '../s.yaml#/x',
      'One Two.md',
      'ch/1.md',
    ]);
    const out = followMoves(src, 'd/i.md', {
      's.yaml': 't.yaml',
      'd/ch': 'e/parts',
      'd/One Two.md': 'd/Three Four.md',
    });
    expect(sourcesOf(out)).toEqual({
      a: '../t.yaml#/x',
      b: {
        files: ['../e/parts/**/*.md', 'Three Four.md'],
        order: ['../e/parts/1.md'],
      },
    });
    expect(followMoves(src, 'd/i.md', { d: 'z' })).toBe(src);
  });
  it('refuses to overwrite a prop bound to data', () => {
    const src = doc('data:\n  a: a.json', '::Embed{#e of="w.tsx" rows="$a"}');
    expect(() =>
      updateProps(src, 'e', { rows: [] }, { rows: { type: 'array' } }),
    ).toThrow(/data.a/);
  });
});

describe('queries', () => {
  const files = snapshot({
    'n/a.md': '---\nstatus: open\n---\nA',
    'n/b.md': '---\nstatus: done\n---\nB',
    'n/.hidden/c.md': 'C',
    'n/d.txt': 'D',
    'n/e.json': '{}',
    'top.md': '## Part\n\nInside\n\n## Other\n',
  });
  it('matches globs and skips hidden and unknown files', () => {
    expect(
      paths(query({ files: '**/*.{md,json}' }, 'n/i.md', files).items),
    ).toEqual(['n/a.md', 'n/b.md', 'n/e.json']);
    expect(paths(query({ files: '/*.md' }, 'n/i.md', files).items)).toEqual([
      'top.md',
    ]);
    expect(
      query({ files: '../../*.md' }, 'n/i.md', files).problems,
    ).toHaveLength(1);
  });
  it('filters by variables', () => {
    const src = doc(
      'data:\n  q: { files: "*.md", where: { bind: meta.status, is: $s } }',
    );
    expect(
      paths(load(src, 'n/i.md', files, { s: 'done' }).values['q']),
    ).toEqual(['n/b.md']);
    const all = load(src, 'n/i.md', files);
    expect(paths(all.values['q'])).toHaveLength(2);
    expect(all.uses).toEqual(['s']);
    expect(affects(all.deps, 'n/new.md')).toBe(true);
    expect(affects(all.deps, 'm/new.md')).toBe(false);
  });
  it('reads one section of a document', () => {
    const r = load(doc('data:\n  t: top.md#part'), 'i.md', files);
    expect((r.values['t'] as Props)['content']).toBe('## Part\n\nInside');
  });
  it('survives hostile patterns', () => {
    const long = `${'a'.repeat(200)}!.md`;
    const t = Date.now();
    expect(
      query({ match: '(a+)+$' }, 'i.md', snapshot({ [long]: '' })).items,
    ).toEqual([]);
    expect(
      query({ match: '(a{1000}){1000}' }, 'i.md', files).problems,
    ).toHaveLength(1);
    expect(Date.now() - t).toBeLessThan(3000);
  });
  it('binds only granted references', () => {
    const src = doc(
      'data:\n  q: { files: a.md }',
      ':::Each{items="$q"}\n::Embed{of="$item.ref"}\n:::',
    );
    const r = load(src, 'n/i.md', files);
    const item = (r.values['q'] as Props[])[0]!;
    expect(boundRef('{{item.ref}}', { item }, r.refs)).toBe('a.md');
    expect(boundRef('$item.path', { item }, r.refs)).toBe(undefined);
    expect(toPlain(src, { ...r, embed: (ref) => `inline ${ref}` })).toBe(
      'inline a.md\n',
    );
  });
  it('reads only what it needs from a host', async () => {
    const read: string[] = [];
    const r = await loadFrom(
      {
        list: async () => [...files.paths()].map((path) => ({ path })),
        read: async (p) => (read.push(p), { text: files.text(p)!, rev: '1' }),
      },
      doc('data:\n  q: { files: a.md }\n  r: { from: $q }'),
      'n/i.md',
    );
    expect(read).toEqual(['n/a.md']);
    expect(paths(r.values['r'])).toEqual(['n/a.md']);
  });
});
