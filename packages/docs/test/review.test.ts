import { describe, expect, it } from 'vitest';
import {
  expandBoard,
  parseBoard,
  patchBoard,
  shortenBoard,
} from '../src/board/index.js';
import {
  diff,
  fold,
  merge,
  parse,
  revert,
  sessions,
  settle,
  undoHunks,
  type Author,
  type Step,
} from '../src/index.js';

const doc = (...b: string[]): string => b.map((x) => `${x}\n`).join('\n');
const labels = (a: string | null, b: string | null, path?: string) =>
  diff(a, b, path ? { path } : {}).hunks.map((h) => h.label);
const all = (a: string, b: string, path?: string) => {
  const o = path ? { path } : {};
  return undoHunks(
    a,
    b,
    diff(a, b, o).hunks.map((h) => h.id),
    o,
  );
};
const one = (a: string, b: string, i: number, path?: string) => {
  const o = path ? { path } : {};
  return undoHunks(a, b, [diff(a, b, o).hunks[i]!.id], o);
};

function rng(seed: number): () => number {
  return () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
}

const plan = doc(
  '# Plan',
  'Intro.',
  '## Storage',
  'We keep files in a local repository.',
  '## Pricing',
  'Free for now.',
);

describe('diff', () => {
  it('describes edits by section', () => {
    const next = `${plan.replace('local', 'shared')}\n## Sync\n\nLater.\n`;
    const d = diff(plan, next);
    expect(d.summary).toBe('Edited Storage and added Sync');
    expect(d.hunks).toHaveLength(2);
    const [e, a] = d.hunks;
    expect(e).toMatchObject({
      kind: 'edit',
      scope: 'block',
      at: 'storage',
      section: 'Storage',
    });
    expect(e!.words).toEqual([
      { kind: 'same', text: 'We keep files in a ' },
      { kind: 'del', text: 'local' },
      { kind: 'add', text: 'shared' },
      { kind: 'same', text: ' repository.' },
    ]);
    expect(next.slice(e!.span!.start, e!.span!.end)).toBe(e!.after);
    expect(plan.slice(e!.was!.start, e!.was!.end)).toBe(e!.before);
    expect(a).toMatchObject({
      kind: 'add',
      before: '',
      after: '## Sync\n\nLater.',
    });
    expect(diff(plan, next)).toEqual(d);
    expect(one(plan, next, 0)).toBe(`${plan}\n## Sync\n\nLater.\n`);
    expect(one(plan, next, 1)).toBe(plan.replace('local', 'shared'));
    expect(all(plan, next)).toBe(plan);
  });

  it('counts additions and removals', () => {
    const next = `${plan}\nOne more.\n\nAnd another.\n`;
    expect(diff(plan, next).summary).toBe('Added 2 paragraphs to Pricing');
    const back = diff(next, plan);
    expect(back.summary).toBe('Removed 2 paragraphs from Pricing');
    expect(back.hunks[0]!.span!.start).toBe(back.hunks[0]!.span!.end);
    expect(one(next, plan, 0)).toBe(`${plan}\nOne more.\n`);
  });

  it('sees renames and moves', () => {
    expect(labels(plan, plan.replace('Pricing', 'Costs'))).toEqual([
      'Renamed Pricing to Costs',
    ]);
    const [a, b, c] = [
      doc('## A', 'Alpha content here.'),
      doc('## B', 'Beta content here.'),
      doc('## C', 'Gamma content here.'),
    ];
    const [x, y] = [`${a}\n${b}\n${c}`, `${b}\n${c}\n${a}`];
    const d = diff(x, y);
    expect(d.hunks.map((h) => [h.kind, h.label])).toEqual([
      ['move', 'Moved A'],
    ]);
    const z = y.replace('Beta content', 'Beta words');
    expect(one(x, z, 1)).toBe(x.replace('Beta content', 'Beta words'));
  });

  it('splits lists per item', () => {
    const a = doc('## Todo', '- [ ] milk\n- [ ] eggs\n- [ ] bread');
    const b = doc('## Todo', '- [x] milk\n- [ ] eggs\n- [ ] bread\n- [ ] jam');
    expect(labels(a, b)).toEqual([
      'Checked off “milk”',
      'Added a list item to Todo',
    ]);
    expect(one(a, b, 0)).toBe(
      doc('## Todo', '- [ ] milk\n- [ ] eggs\n- [ ] bread\n- [ ] jam'),
    );
    expect(
      one('1. one\n2. two\n3. three\n', '1. one\n2. three\n3. four\n', 0),
    ).toBe('1. one\n2. two\n3. three\n4. four\n');
  });

  it('compares frontmatter per key and ignores id', () => {
    expect(
      diff('---\nid: a\n---\n\nHi\n', '---\nid: b\n---\n\nHi\n').hunks,
    ).toEqual([]);
    expect(diff('Hi\n', '---\nid: b\n---\n\nHi\n').hunks).toEqual([]);
    const a =
      '---\ntitle: A\nstate:\n  x: { default: 1 }\n  y: { default: 2 }\n---\n\nHi\n';
    const b =
      '---\ntitle: B\nstate:\n  x: { default: 5 }\n  y: { default: 6 }\n---\n\nHi\n';
    expect(diff(a, b).hunks.map((h) => h.at)).toEqual([
      'title',
      'state.x',
      'state.y',
    ]);
    expect(parse(one(a, b, 1)).meta).toEqual({
      title: 'B',
      state: { x: { default: 1 }, y: { default: 6 } },
    });
    const c = '---\ntitle: T\n---\n\nHi there friend.\n';
    expect(one('Hi there.\n', c, 0)).toBe('Hi there friend.\n');
    expect(one(c, 'Hi there.\n', 0)).toBe('---\ntitle: T\n---\n\nHi there.\n');
  });

  it('handles files, text, and data', () => {
    expect(diff(null, plan).hunks[0]).toMatchObject({
      kind: 'add',
      scope: 'file',
      label: 'Created Plan',
    });
    expect(diff('x', null, { path: 'a/b.ts' }).summary).toBe('Deleted b.ts');
    expect(diff('x', 'y', { path: 'a.png' }).hunks[0]).toMatchObject({
      scope: 'file',
    });
    expect(diff('same', 'same')).toEqual({ hunks: [], summary: 'No changes' });
    expect(labels('a\nb\nc', 'a\nB\nc\nd', 'x.ts')).toEqual([
      'Edited a line',
      'Added a line',
    ]);
    expect(one('a\nb\nc', 'a\nB\nc\nd', 1, 'x.ts')).toBe('a\nB\nc');
    expect(one('a\nb\nc\nd', 'a\nB\nc', 1, 'x.ts')).toBe('a\nB\nc\nd');
    const [j, k] = [
      '{\n  "a": 1,\n  "b": { "c": 2 }\n}\n',
      '{\n  "a": 2,\n  "b": { "c": 3 }\n}\n',
    ];
    const d = diff(j, k, { path: 'x.json' });
    expect(d.hunks.map((h) => h.at)).toEqual(['a', 'b.c']);
    expect(k.slice(d.hunks[1]!.span!.start, d.hunks[1]!.span!.end)).toBe(
      '"c": 3',
    );
    expect(JSON.parse(one(j, k, 1, 'x.json'))).toEqual({ a: 2, b: { c: 2 } });
    expect(one('# c\na: 1\nb: 1\n', '# c\na: 2\nb: 2\n', 0, 'x.yaml')).toBe(
      '# c\na: 1\nb: 2\n',
    );
    expect(diff('[1]', '[2]', { path: 'x.json' }).hunks[0]!.scope).toBe('text');
  });

  it('refuses unknown ids', () => {
    expect(() => undoHunks('a', 'b', ['nope'])).toThrow();
    expect(undoHunks('a', 'b', [])).toBe('b');
  });

  it('undoes random edits exactly and one at a time', () => {
    const r = rng(3);
    const pick = <T>(l: T[]): T => l[Math.floor(r() * l.length)]!;
    const pool = [
      '## Alpha',
      '## Beta',
      'The quick brown fox jumps.',
      'A slow green turtle walks home.',
      '- one\n- two\n- three',
      '---',
      '```js\nlet a = 1;\n```',
      '::Embed{#e of="a.tsx"}',
      '> quoted words here',
    ];
    for (let n = 0; n < 80; n++) {
      const base = Array.from({ length: 3 + Math.floor(r() * 8) }, () =>
        pick(pool),
      );
      const next: string[] = [];
      for (const b of base) {
        const roll = r();
        if (roll < 0.15) continue;
        if (roll < 0.3) next.push(b.replace(/\w+(?=[.\n]|$)/u, 'changed'));
        else if (roll < 0.45) next.push(pick(pool), b);
        else if (roll < 0.5) next.unshift(b);
        else next.push(b);
      }
      const [a, b] = [doc(...base), doc(...next)];
      const d = diff(a, b);
      if (!d.hunks.length) continue;
      expect(all(a, b)).toBe(a);
      for (const h of d.hunks) {
        const u = undoHunks(a, b, [h.id]);
        const count = (t: string) => t.split(h.after).length;
        if (h.kind === 'add') expect(count(u)).toBeLessThan(count(b));
        if (h.kind === 'del') expect(u).toContain(h.before);
      }
    }
  });

  it('bounds large inputs', () => {
    const big = (p: string, n: number) =>
      Array.from({ length: n }, (_, i) => `${i % 2 ? 'same' : p} line ${i}`);
    const t = Date.now();
    const [a, b] = [big('a', 6000).join('\n'), big('b', 6000).join('\n')];
    expect(diff(a, b, { path: 'x.ts' }).hunks.length).toBeLessThanOrEqual(200);
    const [c, d] = [doc(...big('a', 1500)), doc(...big('b', 1500))];
    const r = diff(c, d);
    expect(r.hunks.length).toBeLessThanOrEqual(400);
    expect(all(c, d)).toBe(c);
    expect(Date.now() - t).toBeLessThan(15_000);
  });
});

describe('boards', () => {
  const path = 'b.excalidraw';
  const board = expandBoard({
    elements: [
      {
        id: 'f',
        type: 'frame',
        name: 'Ideas',
        x: 0,
        y: 0,
        width: 1200,
        height: 700,
      },
      { id: 'a', type: 'rectangle', x: 10, y: 10, label: 'Client' },
      { id: 'b', type: 'ellipse', x: 400, y: 10, label: 'Server' },
      { id: 'c', type: 'arrow', start: 'a', end: 'b' },
      { id: 'd', type: 'text', x: 0, y: 900, text: 'Notes' },
    ],
  });
  const patch = (p: object, prior = board) => patchBoard(p, { prior });

  it('ignores bookkeeping', () => {
    const b = parseBoard(board);
    for (const e of b.elements)
      Object.assign(e, { version: 9, versionNonce: 5, updated: 1, seed: 3 });
    expect(diff(board, JSON.stringify(b), { path }).hunks).toEqual([]);
  });

  it('describes elements', () => {
    const next = patch({
      set: [
        { id: 'a', x: 80 },
        { id: 'b', y: 200 },
        { id: 'd', text: 'More notes' },
      ],
    });
    expect(labels(board, next, path)).toEqual([
      'Rearranged 2 elements',
      'Reworded “More notes”',
    ]);
    const u = shortenBoard(one(board, next, 0, path));
    expect(u.find((e) => e.id === 'a')!.x).toBe(10);
    expect(u.find((e) => e.id === 'd')!.text).toBe('More notes');
    expect(all(board, next, path)).toBe(board);
    expect(
      labels(
        board,
        patch({ set: [{ id: 'a', label: 'Web' }], remove: ['d'] }),
        path,
      ),
    ).toEqual(['Reworded “Web”', 'Removed “Notes”']);
    const gone = patch({ set: [{ id: 'a', label: 'Web' }], remove: ['d'] });
    expect(labels(board, one(board, gone, 0, path), path)).toEqual([
      'Removed “Notes”',
    ]);
    expect(
      labels(board, patch({ set: [{ id: 'b', frame: 'f' }] }), path),
    ).toEqual(['Moved “Server” to Ideas']);
  });

  it('treats a later move as a conflict when reverting', () => {
    const moved = patch({ set: [{ id: 'a', x: 100 }] });
    const again = patch({ set: [{ id: 'a', x: 200 }] }, moved);
    expect(merge(moved, again, board, { path }).conflicts).toEqual([]);
    const r = revert(again, [{ before: board, after: moved }], { path });
    expect(r.conflicts.map((c) => c.key)).toEqual(['a']);
    const settled = parseBoard(settle(r.merged!, 'theirs')).elements;
    expect(settled.find((e) => e.id === 'a')!.x).toBe(10);
    const label = parseBoard(board).elements.find(
      (e) => e.containerId === 'a',
    )!;
    expect(settled.find((e) => e.containerId === 'a')!.x).toBe(label.x);
  });
});

describe('data merge', () => {
  it('merges per key', () => {
    const o = { path: 'a.json' };
    const m = merge(
      '{"a":1,"b":{"c":1,"d.e":1}}',
      '{"a":2,"b":{"c":2,"d.e":2}}',
      '{"a":1,"b":{"c":1,"d.e":3},"z":0}',
      o,
    );
    expect(m.conflicts.map((c) => [c.kind, c.key, c.mine, c.theirs])).toEqual([
      ['key', 'b["d.e"]', '2', '3'],
    ]);
    expect(settle(m, 'mine')).toBe(m.text);
    expect(JSON.parse(settle(m, 'theirs'))).toEqual({
      a: 2,
      b: { c: 2, 'd.e': 3 },
      z: 0,
    });
  });
  it('keeps YAML comments', () => {
    const o = { path: 'a.yml' };
    expect(
      merge('# hi\na: 1\nb: 1\n', '# hi\na: 2\nb: 1\n', '# hi\na: 1\nb: 2\n', o)
        .text,
    ).toBe('# hi\na: 2\nb: 2\n');
    const m = merge('a: 1\n', 'a: |\n  x\n  y\n', 'a: ""\n', o);
    expect(settle(m, 'theirs')).toBe('a: ""\n');
    const n = merge('a: 1\n', 'b: 1\n', 'a: 2\n', o);
    expect(settle(n, 'theirs')).toContain('a: 2');
    const e = merge('a: 1\nb: 1\n', 'a: 2\n', 'b: 1\n', o);
    expect(settle(e, 'theirs').trim()).toMatch(/^(\{\})?$/u);
  });
});

describe('revert and fold', () => {
  const v0 = doc('one', 'two', 'three');
  const v1 = doc('ONE', 'two', 'three');
  const v2 = doc('ONE', 'two', 'THREE');
  const v3 = doc('ONE', 'TWO', 'THREE');
  const s1: Step = { before: v0, after: v1 };
  const s2: Step = { before: v2, after: v3 };

  it('reverts around later edits', () => {
    expect(revert(v1, [s1])).toEqual({ text: v0, conflicts: [] });
    expect(revert(v0, [s1])).toEqual({ text: v0, conflicts: [] });
    expect(revert(v2, [s1]).text).toBe(doc('one', 'two', 'THREE'));
    expect(revert(v3, [s1, s2]).text).toBe(doc('one', 'two', 'THREE'));
    const r = revert(doc('Uno', 'two', 'three'), [s1]);
    expect(r.conflicts[0]).toMatchObject({ mine: 'Uno', theirs: 'one' });
    expect(settle(r.merged!, 'theirs')).toBe(v0);
    const both = revert(doc('ONE', 'Dos', 'THREE'), [s1, s2]);
    expect(settle(both.merged!, 'theirs')).toBe(doc('one', 'two', 'THREE'));
  });

  it('handles creation and deletion', () => {
    expect(revert(v0, [{ before: null, after: v0 }]).text).toBe(null);
    expect(revert(null, [{ before: v0, after: null }]).text).toBe(v0);
    expect(
      revert(v1, [{ before: null, after: v0 }]).conflicts[0],
    ).toMatchObject({ kind: 'file', mine: v1, theirs: '', absent: ['theirs'] });
    expect(
      revert(v1, [{ before: v0, after: null }]).conflicts[0],
    ).toMatchObject({ theirs: v0, absent: ['base'] });
    expect(revert(null, [s1])).toEqual({ text: null, conflicts: [] });
    expect(revert(v1, [{ before: null, after: v0 }, s1]).text).toBe(null);
  });

  it('folds interleaved steps', () => {
    expect(fold([s1, { before: v1, after: v2 }])).toEqual({
      before: v0,
      after: v2,
    });
    expect(fold([s1, s2])).toEqual({
      before: v0,
      after: doc('ONE', 'TWO', 'three'),
    });
    expect(
      fold([
        { before: null, after: v0 },
        { before: v0, after: null },
      ]),
    ).toEqual({ before: null, after: null });
    expect(fold([])).toEqual({ before: null, after: null });
  });
});

describe('sessions', () => {
  it('groups consecutive entries', () => {
    const a: Author = { kind: 'person', id: 'a' };
    const b: Author = { kind: 'agent', id: 'a' };
    const e = (by: Author, at: number, item: number, group = 'g') => ({
      by,
      at,
      item,
      group,
    });
    const s = sessions(
      [e(a, 0, 1), e(a, 5, 2), e(b, 6, 3), e(b, 100, 4), e(b, 101, 5, 'h')],
      { gap: 10 },
    );
    expect(s.map((x) => [x.items, x.start, x.end])).toEqual([
      [[1, 2], 0, 5],
      [[3], 6, 6],
      [[4], 100, 100],
      [[5], 101, 101],
    ]);
  });
});

describe('odd input', () => {
  it('never throws', () => {
    const odd = [
      '',
      ' ',
      '\uFEFFa\n\nb',
      '---\n---\n',
      '---\na: 1\n---',
      '---\n{a: 1}\n---\nx',
      '---\nstate: 3\n---\n',
      '---\nstate: {}\n---\n',
      '---\nstate: {__proto__: 1, constructor: {a: 1}}\n---\n',
      'a\r\n\r\nb\r\n',
      '>'.repeat(300) + ' x',
      ':::Open\nx\n\ny',
      '  - a\n  -\n  - b',
      '- a\n-\n- c',
      '{"__proto__":{"x":1},"constructor":2}',
      '{"__proto__":{"x":2},"constructor":3}',
      '{"a":' + '['.repeat(500) + ']'.repeat(500) + '}',
      '{"elements":[null,{"id":1},{"id":"q","type":"arrow","points":"x"},{"id":"r","points":[null]}]}',
      '{"elements":[{"id":"q","type":"arrow","points":"y","x":4},{"id":"r","points":[null],"x":3}]}',
      '[]',
      'a: &a [*a]\n',
      '? [a]\n: 1\n',
      'a: 1\n---\nb: 2\n',
      '__proto__: 1\nconstructor: {toString: 2}\n',
      '__proto__: 2\nconstructor: {toString: 3}\n',
    ];
    for (const path of ['a.md', 'a.json', 'a.yaml', 'a.excalidraw', 'a.ts'])
      for (let i = 0; i < odd.length; i++)
        for (const j of [(i + 1) % odd.length, (i + 7) % odd.length]) {
          const [a, b] = [odd[i]!, odd[j]!];
          const d = diff(a, b, { path });
          for (const h of d.hunks) undoHunks(a, b, [h.id], { path });
          const m = merge(a, b, odd[(j + 1) % odd.length]!, { path });
          settle(m, 'theirs');
        }
    expect(({} as Record<string, unknown>)['x']).toBeUndefined();
  });
});
