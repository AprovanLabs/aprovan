import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { load, loadAsync, query, readAsync, snapshot } from '../src/data/index.js';
import * as d from '../src/index.js';

vi.mock('../src/widgetdef/index.js', async (orig) => ({
  ...(await orig<object>()),
  computes: (s: string) => s.includes('compute'),
}));

const def: d.TypeDef = {
  name: 'kanban',
  label: 'Board',
  version: 1,
  encoding: 'yaml',
  template: { cards: [] },
  schema: {
    type: 'object',
    properties: {
      cards: {
        type: 'array',
        key: 'id',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            spec: { type: 'string', format: 'ref' },
            notes: { type: 'string', format: 'markdown' },
            block: { format: 'block' },
          },
        },
      },
    },
  },
};
const calc: d.TypeDef = { name: 'calc', label: 'Calc', version: 1, encoding: 'yaml', schema: { type: 'object' } };

const P = 'p/road.kanban.yaml';
const SRC = `# kept
doc: 1
title: Roadmap
state:
  mode: { values: [a, b] }
  pick: { type: string, saved: true }
data:
  spend: costs.yaml
kanban:
  version: 1
  cards:
    - id: one
      title: One
      spec: spec.md#top
      notes: See [spec](spec.md).
      block: { name: Embed, props: { of: w.tsx, n: 1, mode: $mode, pick: $pick, rows: $spend } }
    - id: two
      title: Two
`;

beforeAll(() => {
  d.registerTypes('test', [
    def,
    d.declared(calc, {
      evaluates: () => true,
      derives: () => ['total'],
      read: (_f, frag, e) => e?.read(frag),
    }),
  ]);
});
afterAll(() => d.registerTypes('test', []));

const read = (s = SRC) => d.readFile(P, s)!;
const cards = (s: string) => read(s).content['cards'] as d.Props[];

describe('typed files', () => {
  it('recognizes types', () => {
    expect(d.typeOf('a.md')).toBe('document');
    expect(d.typeOf('a.slides.md')).toBe('deck');
    expect(d.typeOf('a.excalidraw')).toBe('whiteboard');
    expect(d.typeOf('a.sheet.json')).toBe('sheet');
    expect(d.typeOf(P)).toBeUndefined();
    expect(d.typeOf(P, SRC)).toBe('kanban');
    expect(d.typeOf('a.claims.json', '{"claims":{}}')).toBeUndefined();
    expect(d.typeOf('a.prompt.md', '# hi')).toBe('document');
    expect(d.readFile('a.other.yaml', 'doc: 1\nother: {}\n')!.known).toBe(false);
    expect(read(SRC.replace('version: 1', 'version: 2')).readOnly).toBe(true);
    expect(() => d.registerTypes('x', [{ ...def, name: 'sheet' }])).toThrow();
  });

  it('creates, describes, and edits', () => {
    expect(d.createFile('kanban', 'n.kanban.yaml', 'New')).toContain('kanban:');
    expect(JSON.parse(d.createFile('kanban', 'n.kanban.json', 'New')).kanban.cards).toEqual([]);
    const a = d.adapterFor(read());
    expect(a.validate(read())).toEqual([]);
    expect(a.describe(read()).sections.map((s) => s.id)).toEqual(['one', 'two']);
    const out = d.patchFile(P, SRC, { set: [{ id: 'two', title: 'Deux' }, { id: 'three', title: '3' }], remove: ['one'] });
    expect(out.startsWith('# kept')).toBe(true);
    expect(cards(out).map((c) => c['title'])).toEqual(['Deux', '3']);
    expect(() => d.patchFile(P, SRC, { set: [{ id: 'two', title: 5 }] })).toThrow();
    expect(read(d.setFileMeta(P, SRC, { id: 'abc' })).meta['id']).toBe('abc');
    expect(a.read(read(), 'two')).toEqual({ id: 'two', title: 'Two' });
    expect(a.read(read(), '/cards/0/title')).toBe('One');
    expect(a.plain(read())).toContain('| id | title |');
  });

  it('follows moves', () => {
    expect(d.fileRefs(P, SRC).map((r) => r.kind).sort()).toEqual(['data', 'embed', 'link', 'prop']);
    const out = d.followFileMoves(P, SRC, { 'p/spec.md': 'q/spec.md', 'p/w.tsx': 'p/x.tsx' });
    expect(cards(out)[0]!['spec']).toBe('../q/spec.md#top');
    expect(cards(out)[0]!['notes']).toBe('See [spec](../q/spec.md).');
    expect(out).toContain('x.tsx');
  });

  it('merges, diffs, and reverts per item', () => {
    const mine = d.patchFile(P, SRC, { set: [{ id: 'one', title: 'A' }] });
    const theirs = d.patchFile(P, SRC, { set: [{ id: 'two', title: 'B' }] });
    const m = d.merge(SRC, mine, theirs, { path: P });
    expect(m.conflicts).toEqual([]);
    expect(cards(m.text).map((c) => c['title'])).toEqual(['A', 'B']);
    const clash = d.merge(SRC, mine, d.patchFile(P, SRC, { set: [{ id: 'one', title: 'C' }] }), { path: P });
    expect(clash.conflicts[0]!.key).toBe('/kanban/cards/0/title');
    expect(cards(d.settle(clash, 'theirs'))[0]!['title']).toBe('C');
    expect(cards(d.settle(clash, 'theirs', { path: P }))[0]!['title']).toBe('C');
    const diff = d.diff(SRC, m.text, { path: P });
    expect(diff.hunks.map((h) => h.label)).toEqual(['Edited A in Roadmap', 'Edited B in Roadmap']);
    expect(cards(d.undoHunks(SRC, m.text, [diff.hunks[0]!.id], { path: P }))[0]!['title']).toBe('One');
    const r = d.revert(m.text, [{ before: SRC, after: mine }], { path: P });
    expect(cards(r.text!).map((c) => c['title'])).toEqual(['One', 'B']);
    const an = d.anchorFor(SRC, 'two', { path: P });
    expect(d.locate(theirs, an, { path: P })).toEqual({ at: 'two' });
  });

  it('routes updates', () => {
    const ed = { n: { type: 'number' as const }, mode: {}, pick: {}, rows: {} };
    const r = d.routeUpdate(read(), 'one', { n: 2, mode: 'b', pick: 'yes' }, ed);
    expect(r.visit).toEqual({ mode: 'b' });
    expect(d.valuesOf(r.source, { path: P })['pick']).toBe('yes');
    expect(d.answers(r.source, { path: P })[0]!.value).toBe('yes');
    expect(() => d.routeUpdate(read(), 'one', { rows: 1 }, ed)).toThrow(/data.spend/);
    expect(d.routeUpdate(read(), 'one', { n: 3 }, ed, { present: true })).toEqual({ source: SRC, visit: {}, held: { n: 3 } });
    expect(d.updateProps(SRC, 'one', { n: 9 }, ed, { path: P })).toContain('n: 9');
    const md = d.readFile('a.md', '---\nstate:\n  mode: { values: [a, b] }\n---\n::Embed{#e of="w.tsx" mode="$mode"}\n')!;
    expect(d.routeUpdate(md, 'e', { mode: 'b' }, ed).visit).toEqual({ mode: 'b' });
  });
});

describe('typed data', () => {
  const files = { [P]: SRC, 'p/costs.yaml': '[1, 2]' };
  it('reads typed files', () => {
    const r = load('---\ndata:\n  c: road.kanban.yaml#two\n---\n', 'p/a.md', snapshot(files));
    expect(r.values['c']).toEqual({ id: 'two', title: 'Two' });
    expect(r.deps.files).toContain('p/costs.yaml');
    const q = query({ files: '*.yaml' }, 'p/a.md', snapshot(files));
    expect(q.items[1]).toMatchObject({ type: 'kanban', name: 'road', title: 'Roadmap' });
  });

  it('evaluates asynchronously and stops cycles', async () => {
    const tree = snapshot({
      'a.calc.yaml': 'doc: 1\ndata:\n  x: x.json\ncalc: {}\n',
      'b.calc.yaml': 'doc: 1\ndata:\n  x: b2.calc.yaml#total\ncalc: {}\n',
      'b2.calc.yaml': 'doc: 1\ndata:\n  x: b.calc.yaml#total\ncalc: {}\n',
      'x.json': '4',
    });
    const sheet: d.Evaluator = async (j) => {
      const total = Number(j.inputs['x'] ?? 0) * 2;
      return { values: { total }, read: (f) => (f === 'total' ? total : undefined), problems: [] };
    };
    const r = await loadAsync('---\ndata:\n  t: a.calc.yaml#total\n---\n', 'd.md', tree, {}, { evaluators: { sheet } });
    expect(r.values['t']).toBe(8);
    const own = await loadAsync(tree.text('a.calc.yaml')!, 'a.calc.yaml', tree, {}, { evaluators: { sheet } });
    expect(own.derived).toEqual({ total: 8 });
    expect((await readAsync('a.calc.yaml', 'total', tree, { evaluators: { sheet } })).value).toBe(8);
    const loop = await loadAsync(tree.text('b.calc.yaml')!, 'b.calc.yaml', tree, {}, { evaluators: { sheet } });
    expect(loop.problems.map((p) => p.message).join()).toMatch(/circle/);
  });

  it('reads widget outputs', async () => {
    const doc = '---\ndata:\n  x: x.json\n  t: "#m.total"\n---\n::W{#m n="$x"}\n';
    const tree = snapshot({ 'd.md': doc, 'x.json': '5', 'w.tsx': 'compute', 'docpack.yaml': 'doc: 1\nimport: { W: ./w.tsx }\n' });
    const widget: d.Evaluator = async (j) => ({ values: { total: Number(j.inputs['n']) + 1 }, read: () => undefined, problems: [] });
    const r = await loadAsync(doc, 'd.md', tree, {}, { evaluators: { widget }, outputs: true });
    expect(r.values['t']).toBe(6);
    expect(r.outputs).toEqual({ m: { total: 6 } });
    const far = await loadAsync('---\ndata:\n  t: d.md#m\n---\n', 'e.md', tree, {}, { evaluators: { widget } });
    expect(far.values['t']).toEqual({ total: 6 });
  });
});

describe('packages', () => {
  const M = 'doc: 1\ntitle: Launch\nopen: b.md\norder: [b.md, ../x.md]\nimport: { W: ./w/w.tsx }\n';
  it('reads manifests', () => {
    const m = d.readPack(M, 'l');
    expect(m.order).toEqual(['b.md']);
    expect(m.problems).toHaveLength(1);
    const all = ['l/docpack.yaml', 'l/a.md', 'l/b.md'];
    expect(d.packOrder('l', m, all)).toEqual(['l/b.md', 'l/a.md']);
    expect(d.packOpen('l', m, (p) => all.includes(p))).toBe('l/b.md');
    expect(d.manifestFor('l/s/a.md', (p) => all.includes(p))).toBe('l/docpack.yaml');
    expect(d.importsOf('l/s/a.md', {}, snapshot({ 'l/docpack.yaml': M }))).toEqual({ W: '../w/w.tsx' });
    expect(d.followFileMoves('l/docpack.yaml', M, { 'l/b.md': 'l/c.md' })).toContain('open: c.md');
    expect(d.fileTree(all, { owners: { l: 'l/b.md' } }).owner('l')).toBe('l/b.md');
  });
});

it('recognizes the published fixtures', async () => {
  const { readFileSync } = await import('node:fs');
  const cases = JSON.parse(readFileSync(new URL('../spec/fixtures/types/recognize.json', import.meta.url), 'utf8')) as { path: string; text: string; expect: string | null }[];
  for (const c of cases) expect(d.typeOf(c.path, c.text) ?? null, c.path).toBe(c.expect);
});
