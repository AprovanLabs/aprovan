import { describe, expect, it } from 'vitest';
import {
  boardAnswers,
  choiceIn,
  embedIn,
  expandBoard,
  mergeBoards,
  parseBoard,
  patchBoard,
  shortenBoard,
  type BoardElement,
} from '../src/board/index.js';
import {
  answers,
  blocksOf,
  matches,
  parse,
  propsOf,
  readEditable,
  setValue,
  showValue,
  updateProps,
  valuesOf,
  type Editable,
  type Props,
} from '../src/index.js';

const o = { path: 'plan.excalidraw' };
const code = (c: string) => expect.objectContaining({ code: c });
const el = (b: string, id: string): BoardElement =>
  parseBoard(b).elements.find((e) => e.id === id)!;

const board = expandBoard([
  {
    id: 'a',
    type: 'rectangle',
    x: 0,
    y: 0,
    label: 'Recall',
    choice: { group: 'first-spike', title: 'Which spike first?' },
  },
  {
    id: 'b',
    type: 'embed',
    of: 'spikes/mastery.tsx',
    x: 400,
    y: 0,
    choice: { group: 'first-spike', recommended: true },
  },
  {
    id: 'c',
    type: 'text',
    x: 0,
    y: 600,
    text: 'One',
    choice: { group: 'more', many: true },
  },
  {
    id: 'd',
    type: 'frame',
    x: 0,
    y: 800,
    name: 'Two',
    choice: { group: 'more' },
  },
]);

describe('board choices', () => {
  it('reads groups as answers', () => {
    expect(el(board, 'a')['choice']).toBeUndefined();
    expect(el(board, 'a')['customData'].choice).toEqual({
      group: 'first-spike',
      title: 'Which spike first?',
    });
    expect(answers(board, o)).toEqual([
      {
        name: 'first-spike',
        label: 'Which spike first?',
        type: 'enum',
        value: null,
        recommended: 'b',
        options: [
          { value: 'a', label: 'Recall' },
          { value: 'b', label: 'mastery' },
        ],
        at: 'a',
      },
      {
        name: 'more',
        label: 'more',
        type: 'list',
        value: null,
        options: [
          { value: 'c', label: 'One' },
          { value: 'd', label: 'Two' },
        ],
        at: 'c',
      },
    ]);
    expect(answers('not json', o)).toEqual([]);
  });

  it('chooses and clears', () => {
    const one = setValue(board, 'first-spike', 'a', o);
    const two = setValue(one, 'first-spike', 'b', o);
    expect(choiceIn(el(two, 'a'))?.chosen).toBeUndefined();
    expect(choiceIn(el(two, 'b'))?.chosen).toBe(true);
    expect(embedIn(el(two, 'b'))?.of).toBe('spikes/mastery.tsx');
    expect(el(two, 'b')['version']).toBe(el(board, 'b')['version'] + 1);
    expect(matches({ bind: 'first-spike', is: 'b' }, valuesOf(two, o))).toBe(
      true,
    );
    expect(setValue(two, 'first-spike', 'b', o)).toBe(two);
    expect(boardAnswers(setValue(two, 'first-spike', null, o))).toEqual(
      boardAnswers(board),
    );
    const many = setValue(board, 'more', ['d', 'c'], o);
    expect(showValue(answers(many, o)[1]!)).toBe('One, Two');
    expect(() => setValue(board, 'more', 'c', o)).toThrow(code('invalid'));
    expect(() => setValue(board, 'first-spike', 'c', o)).toThrow(
      code('invalid'),
    );
    expect(() => setValue(board, 'nope', 'c', o)).toThrow(code('not-found'));
  });

  it('round-trips through the short form', () => {
    const chosen = setValue(board, 'first-spike', 'b', o);
    const short = shortenBoard(chosen);
    expect(short[1]!['choice']).toEqual({
      group: 'first-spike',
      recommended: true,
      chosen: true,
    });
    expect(parseBoard(expandBoard(short, { prior: chosen })).elements).toEqual(
      parseBoard(chosen).elements,
    );
    expect(boardAnswers(expandBoard(short))).toEqual(boardAnswers(chosen));
  });

  it('patches single fields', () => {
    const patch = (prior: string, set: BoardElement[]) =>
      patchBoard({ set }, { prior });
    let b = patch(board, [{ id: 'b', choice: { chosen: true } }]);
    expect(choiceIn(el(b, 'b'))).toEqual({
      group: 'first-spike',
      recommended: true,
      chosen: true,
    });
    b = patch(b, [{ id: 'b', x: 500, props: { n: 1 } }]);
    expect(choiceIn(el(b, 'b'))?.chosen).toBe(true);
    b = patch(b, [{ id: 'a', choice: { chosen: true } }]);
    expect(boardAnswers(b)[0]!.value).toBe('a');
    expect(choiceIn(el(b, 'b'))?.chosen).toBeUndefined();
    b = patch(b, [{ id: 'a', choice: null }]);
    expect(choiceIn(el(b, 'a'))).toBeUndefined();
    b = patch(b, [{ id: 'e', type: 'ellipse', choice: { group: 'new' } }]);
    expect(boardAnswers(b).at(-1)!.name).toBe('new');
    expect(() => patch(b, [{ id: 'a', choice: { chosen: true } }])).toThrow(
      code('invalid'),
    );
    expect(() =>
      patch(b, [{ id: 'a', choice: { group: 'g', picked: true } }]),
    ).toThrow(code('invalid'));
    expect(() =>
      expandBoard([
        { id: 'x', type: 'rectangle', choice: { group: 'g', chosen: true } },
        { id: 'y', type: 'rectangle', choice: { group: 'g', chosen: true } },
      ]),
    ).toThrow(code('invalid'));
  });

  it('merges choices in different groups', () => {
    const m = mergeBoards(
      board,
      setValue(board, 'first-spike', 'a', o),
      setValue(board, 'more', ['c'], o),
    );
    expect(m.conflicts).toEqual([]);
    expect(valuesOf(m.text, o)).toEqual({ 'first-spike': 'a', more: ['c'] });
  });
});

describe('editable props', () => {
  const editable: Editable = {
    layout: { enum: ['list', 'grid'] },
    size: { type: 'number' },
    note: { type: ['string', 'null'] },
  };
  const src =
    '---\nstate:\n  view: { saved: true, values: [list, grid] }\n  tmp: { default: 1 }\n---\n\n::Embed{#w of="w.tsx" layout="list"}\n\n::Embed{of="v.tsx" layout="$view" size="$tmp"}\n';

  it('reads declarations', () => {
    expect(readEditable(editable)).toEqual(editable);
    expect(
      readEditable({ n: { type: 'integer', default: 2, title: 'N' } }),
    ).toEqual({ n: { type: 'integer' } });
    for (const bad of [
      undefined,
      null,
      'x',
      [],
      {},
      { of: { type: 'string' } },
      { a: 'string' },
      { a: { type: 'date' } },
      { a: { type: 'number', multipleOf: 1 } },
      { a: { enum: [] } },
      { a: { type: 'string', format: 'ref' } },
      { a: { items: { anyOf: [1] } } },
    ])
      expect(readEditable(bad)).toBeUndefined();
  });

  it('rewrites props on the block', () => {
    expect(updateProps(src, 'w', { layout: 'grid' }, editable)).toBe(
      src.replace('layout="list"', 'layout="grid"'),
    );
    expect(updateProps(src, 'w', { layout: 'list' }, editable)).toBe(src);
    const out = updateProps(src, 'w', { size: 3 }, editable);
    expect(blocksOf(parse(out).children)[0]!.props).toEqual({
      of: 'w.tsx',
      layout: 'list',
      size: 3,
    });
  });

  it('sets a bound saved variable', () => {
    const node = blocksOf(parse(src).children)[1]!;
    const out = updateProps(src, node, { layout: 'grid' }, editable);
    expect(valuesOf(out)['view']).toBe('grid');
    expect(
      out.endsWith('::Embed{of="v.tsx" layout="$view" size="$tmp"}\n'),
    ).toBe(true);
    const both = updateProps(src, node, { layout: 'grid', size: 4 }, editable);
    const doc = parse(both);
    expect(propsOf(blocksOf(doc.children)[1]!, valuesOf(both))).toEqual({
      of: 'v.tsx',
      layout: 'grid',
      size: 4,
    });
    expect(() =>
      updateProps(src, node, { layout: 'table' }, { layout: {} }),
    ).toThrow(code('invalid'));
  });

  it('keeps written text literal', () => {
    for (const note of ['$view', '$$x', 'say "hi"\n& bye']) {
      const out = updateProps(src, 'w', { note }, editable);
      const b = blocksOf(parse(out).children)[0]!;
      expect(propsOf(b, valuesOf(out))['note']).toBe(note);
    }
    expect(() => updateProps(src, 'w', { note: '{{view}}' }, editable)).toThrow(
      code('invalid'),
    );
  });

  it('refuses what is not allowed', () => {
    const no = (props: unknown, e: Editable = editable, s = src, t = 'w') =>
      expect(() => updateProps(s, t, props as Props, e)).toThrow(
        code('invalid'),
      );
    no({ other: 1 });
    no({ of: 'x.tsx' }, { of: { type: 'string' } });
    no({ layout: 'table' });
    no({ size: '3' });
    no({ size: Number.NaN });
    no({ toString: 1 });
    no({ note: 'x'.repeat(9000) });
    no({ title: 'x' }, { title: {} }, '::Callout{#w}', 'w');
    expect(() => updateProps(src, 'zz', { size: 1 }, editable)).toThrow(
      code('not-found'),
    );
  });

  it('rewrites props on a card', () => {
    const out = updateProps(
      board,
      'b',
      { layout: 'grid', size: 2 },
      editable,
      o,
    );
    expect(embedIn(el(out, 'b'))).toEqual({
      of: 'spikes/mastery.tsx',
      props: { layout: 'grid', size: 2 },
    });
    expect(choiceIn(el(out, 'b'))?.recommended).toBe(true);
    expect(updateProps(out, 'b', { size: 2 }, editable, o)).toBe(out);
    expect(() => updateProps(board, 'a', { size: 2 }, editable, o)).toThrow(
      code('invalid'),
    );
    expect(() => updateProps(board, 'zz', { size: 2 }, editable, o)).toThrow(
      code('not-found'),
    );
  });
});
