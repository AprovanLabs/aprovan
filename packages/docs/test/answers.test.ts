import { describe, expect, it } from 'vitest';
import {
  answers,
  defaults,
  matches,
  MAX_TEXT,
  merge,
  parse,
  propsOf,
  setValue,
  setValues,
  settle,
  showValue,
  toPlain,
  validate,
  valuesOf,
  type Value,
} from '../src/index.js';

const doc = (head: string, body = '\nBody.\n'): string =>
  `---\n${head}\n---\n${body}`;

const BLOCK = doc(`# kept
title:   'Plan'   # spacing kept
state:
  lookup:
    type: enum
    saved: true
    label: Where should lookup run?
    values: [server, hybrid]  # choices
    labels: { server: Server only }
    default: hybrid
  # between
  note:
    saved: true
    label: Notes
  spikes: { type: list, saved: true, values: [a, b, c] }
  lang: { values: [es, en] }
tags: [x]`);

const LAYOUTS = [
  BLOCK,
  doc('state:\n    note: {saved: true}\n    other: {default: 1}'),
  doc('state:\n  note: { saved: true, value: old, label: L }'),
  doc('state:\n  note: { value: old, saved: true }'),
  doc(
    'state:\n  note:\n    value: |\n      old\n      text\n\n    saved: true',
  ),
  doc('state:\n  note:\n    saved: true\n    value: >-\n      old\n\n# end'),
  doc('state:\n  note:\n    saved: true\n    value:'),
  doc('state:\n  note:\n    saved: true\n    value: "multi\n      line" # c'),
  doc('state: { note: { saved: true }, other: { default: 1 } }'),
  doc('{ state: { note: { saved: true } }, title: T }'),
  doc('state:\n  note: {\n    saved: true,\n  }'),
  doc('base: &b { saved: true }\nstate:\n  note: *b'),
  doc('state:\n  note: &b\n    saved: true\n  copy: *b'),
  doc('state:\n  "note":\n    saved: true'),
  BLOCK.replace(/\n/gu, '\r\n'),
  `\uFEFF${BLOCK}`,
];

const AWKWARD = [
  'plain words',
  "It's fine, really?",
  '',
  ' ',
  '  padded  ',
  'two\nlines',
  'para\n\nbreak\n',
  '\nlead',
  'crlf\r\nhere\r',
  'a\n---\nb\n...\n',
  '---',
  '...',
  'say "hi" and \'bye\' \\ back',
  'key: value # not a comment',
  '- item',
  '[a, b]',
  '{a: 1}',
  '&anchor *alias !!str %x @y `z` |>',
  'true',
  'yes',
  'No',
  'null',
  '~',
  '123',
  '1e5',
  '0x1F',
  '.inf',
  '2026-12-30',
  '<<',
  'tab\there\u0000\u0007\u007f\u0085\u2028\u2029\ufeff',
  'lone \ud800 surrogate',
  'émoji 😀 日本語',
  '{{lookup}} $lookup',
];

describe('saved variables', () => {
  it('start unanswered and keep the recommendation apart', () => {
    const d = parse(BLOCK);
    expect(d.problems).toEqual([]);
    expect(d.state['lookup']).toMatchObject({
      saved: true,
      recommended: 'hybrid',
      default: 'hybrid',
    });
    expect(d.state['lookup']!.value).toBeUndefined();
    expect(d.state['lang']).toEqual({
      type: 'enum',
      default: 'es',
      values: ['es', 'en'],
    });
    expect(defaults(d.state)).toEqual({
      lookup: null,
      note: null,
      spikes: null,
      lang: 'es',
    });
    expect(valuesOf(setValue(BLOCK, 'lookup', 'server'))['lookup']).toBe(
      'server',
    );
  });

  it('give unsaved lists their starting items', () => {
    const d = parse(
      doc(
        'state:\n  a: { type: list, values: [x, y], default: [y] }\n  b: { type: list, values: [x] }',
      ),
    );
    expect(d.state['a']!.default).toBe('');
    expect(defaults(d.state)).toEqual({ a: ['y'], b: [] });
  });

  it('read an answer that no longer fits as unanswered', () => {
    const src = doc('state:\n  a: { saved: true, values: [x], value: gone }');
    expect(answers(src)[0]!.value).toBeNull();
    expect(validate(src)).toMatchObject([
      { code: 'variable', severity: 'warning' },
    ]);
    expect(setValue(src, 'a', null)).toBe(
      doc('state:\n  a: { saved: true, values: [x] }'),
    );
  });
});

describe('setValue', () => {
  it('touches only that entry', () => {
    const one = setValue(BLOCK, 'lookup', 'server');
    expect(one).toBe(
      BLOCK.replace(
        'default: hybrid\n',
        'default: hybrid\n    value: server\n',
      ),
    );
    const two = setValue(one, 'spikes', ['c', 'a', 'c']);
    expect(two).toBe(one.replace('[a, b, c] }', '[a, b, c], value: [a, c] }'));
    expect(setValue(two, 'lookup', 'hybrid')).toBe(
      two.replace('value: server', 'value: hybrid'),
    );
    expect(setValues(two, { lookup: null, spikes: null })).toBe(BLOCK);
    expect(setValue(BLOCK, 'lookup', null)).toBe(BLOCK);
    expect(setValue(one, 'lookup', 'server')).toBe(one);
  });

  it('keeps a comment beside the value', () => {
    const src = doc('state:\n  a:\n    saved: true\n    value: x   # mine\n');
    expect(setValue(src, 'a', 'z')).toBe(src.replace('value: x', 'value: z'));
  });

  it('round-trips awkward text in every layout', () => {
    LAYOUTS.forEach((src, i) => {
      const before = parse(src);
      expect(before.state['note']?.saved).toBe(true);
      const texts =
        i < 2
          ? [...AWKWARD, 'x'.repeat(MAX_TEXT)]
          : AWKWARD.filter((_, j) => (i + j) % 4 === 0);
      for (const text of texts) {
        const out = setValue(src, 'note', text);
        const after = parse(out);
        expect(after.state['note']!.value, `${src} ${text}`).toBe(text);
        expect(after.children.map((n) => n.type)).toEqual(['paragraph']);
        expect(out.endsWith(src.slice(before.head!.end))).toBe(true);
        for (const [k, v] of Object.entries(before.state))
          if (k !== 'note') expect(after.state[k]).toEqual(v);
        const cleared = parse(setValue(out, 'note', null));
        expect(cleared.state['note']!.value).toBeUndefined();
      }
    });
  });

  it('round-trips awkward choices', () => {
    const choices = ['a, b', 'c]', 'what?', 'true', 'x: y', 'two\nlines'];
    const src = doc(
      `state:\n  l: ${JSON.stringify({ type: 'list', saved: true, values: choices })}\n  e:\n    saved: true\n    values: ${JSON.stringify(choices)}`,
    );
    expect(valuesOf(setValue(src, 'l', choices))['l']).toEqual(choices);
    for (const c of choices)
      expect(valuesOf(setValue(src, 'e', c))['e']).toBe(c);
  });

  it('refuses what does not fit', () => {
    const src = doc(
      'state:\n  n: { type: number, saved: true, min: 0, max: 5 }\n  b: { type: boolean, saved: true }',
    );
    const bad = (s: string, k: string, v: unknown, code = 'invalid') =>
      expect(() => setValue(s, k, v as Value)).toThrow(
        expect.objectContaining({ code }),
      );
    bad(BLOCK, 'lookup', 'cloud');
    bad(BLOCK, 'note', 'x'.repeat(MAX_TEXT + 1));
    bad(BLOCK, 'spikes', 'a');
    bad(BLOCK, 'spikes', ['z']);
    bad(BLOCK, 'lang', 'en');
    bad(BLOCK, 'nope', 'en', 'not-found');
    bad('No frontmatter', 'nope', 'en', 'not-found');
    bad(doc('doc: 2\nstate:\n  a: { saved: true }'), 'a', 'x', 'read-only');
    bad(doc('state: ['), 'a', 'x');
    bad(src, 'n', 6);
    bad(src, 'b', 'maybe');
    expect(() => setValue(BLOCK, 'note', 'x', { path: 'a.ts' })).toThrow();
    expect(valuesOf(setValues(src, { n: 3, b: false }))).toEqual({
      n: 3,
      b: false,
    });
  });
});

describe('answers', () => {
  const src = doc(
    'state:\n  idle: { saved: true }\n  why: { saved: true, value: Because }\n  pick: { saved: true, values: [a, b], default: b, value: a }',
    '\n## Choice\n\n::Option{bind="pick" value="a" label="Alpha"}\n\n::Option{bind="pick" value="b"}\n\n### Detail\n\n::Input{#why-box bind="why" label="Why?" multiline}\n',
  );

  it('lists saved variables in document order', () => {
    expect(answers(src)).toEqual([
      {
        name: 'pick',
        label: 'pick',
        type: 'enum',
        value: 'a',
        recommended: 'b',
        options: [
          { value: 'a', label: 'Alpha' },
          { value: 'b', label: 'b' },
        ],
        at: 'choice',
      },
      {
        name: 'why',
        label: 'Why?',
        type: 'string',
        value: 'Because',
        at: 'why-box',
      },
      { name: 'idle', label: 'idle', type: 'string', value: null },
    ]);
    expect(answers(parse(src))).toEqual(answers(src, { path: 'a.slides.md' }));
    expect(answers(src, { path: 'a.ts' })).toEqual([]);
    expect(valuesOf(src, { path: 'a.json' })).toEqual({});
    expect(validate(src)).toEqual([]);
    expect(
      propsOf({ name: 'Input', props: { bind: 'why', multiline: '' } }, {}),
    ).toEqual({ bind: 'why', multiline: true });
  });

  it('shows values for people', () => {
    const [pick, , idle] = answers(src);
    expect(showValue(pick!)).toBe('Alpha');
    expect(showValue(pick!, 'b')).toBe('b');
    expect(showValue(pick!, null)).toBe('Unanswered');
    expect(showValue(idle!)).toBe('Unanswered');
    expect(showValue(pick!, ['a', 'b'])).toBe('Alpha, b');
    expect(showValue(pick!, [])).toBe('None');
    expect(showValue(idle!, true)).toBe('Yes');
    expect(showValue(idle!, 0)).toBe('0');
  });

  it('matches like When', () => {
    const v = { pick: 'a', list: ['a', 'b'], none: [], open: null, 'g-1': 'x' };
    expect(matches({ bind: 'pick', is: 'a' }, v)).toBe(true);
    expect(matches({ bind: '$pick' }, v)).toBe(true);
    expect(matches({ bind: 'list', is: 'b' }, v)).toBe(true);
    expect(matches({ bind: 'list', is: 'c' }, v)).toBe(false);
    expect(matches({ bind: 'none' }, v)).toBe(false);
    expect(matches({ bind: 'open' }, v)).toBe(false);
    expect(matches({ bind: 'open', is: 'a' }, v)).toBe(false);
    expect(matches({ bind: 'g-1', is: 'x' }, v)).toBe(true);
  });

  it('prints multiline answers safely', () => {
    const out = toPlain(setValue(src, 'why', '# one\n\n- two\n1. three'));
    expect(out).toContain('**Why?**\n\n> \\# one\n>\n> \\- two\n> 1\\. three');
  });
});

describe('merging state', () => {
  it('merges answers to different questions', () => {
    const mine = setValue(BLOCK, 'lookup', 'server');
    const theirs = setValue(BLOCK, 'note', 'hi\nthere');
    const m = merge(BLOCK, mine, theirs);
    expect(m.conflicts).toEqual([]);
    expect(m.text).toBe(setValue(mine, 'note', 'hi\nthere'));
  });

  it('conflicts per variable', () => {
    const mine = setValues(BLOCK, { lookup: 'server', note: 'mine' });
    const theirs = setValues(BLOCK, { lookup: 'hybrid', spikes: ['a'] });
    const m = merge(BLOCK, mine, theirs);
    expect(m.conflicts.map((c) => c.key)).toEqual(['state.lookup']);
    const c = m.conflicts[0]!;
    expect(m.text.slice(c.start, c.end)).toBe(c.mine);
    expect(valuesOf(settle(m, 'theirs'))).toMatchObject({
      lookup: 'hybrid',
      note: 'mine',
      spikes: ['a'],
    });
  });

  it('handles other layouts', () => {
    const vars = (a: string, b: string, c = '') =>
      `a: { saved: true${a} }, b: { saved: true${b} }${c}`;
    const flow = (a: string, b: string, c = '') =>
      doc(`state: { ${vars(a, b, c)} }`);
    const m = merge(
      flow('', ''),
      flow(', value: 1', ''),
      flow('', ', value: 2', ', c: { default: 3 }'),
    );
    expect(m.conflicts).toEqual([]);
    expect(valuesOf(m.text)).toEqual({ a: '1', b: '2', c: 3 });

    const deep = (n: number, a: string, b: string) =>
      doc(
        `state:\n${' '.repeat(n)}a: { default: ${a} }\n${' '.repeat(n)}b: { default: ${b} }`,
      );
    expect(
      valuesOf(
        merge(deep(2, 'x', 'x'), deep(4, 'y', 'x'), deep(2, 'x', 'z')).text,
      ),
    ).toEqual({ a: 'y', b: 'z' });

    const both = merge(
      doc('title: T'),
      doc('title: T\nstate:\n  a: { default: 1 }'),
      doc('title: T\nstate:\n  b: { default: 2 }'),
    );
    expect(both.conflicts).toEqual([]);
    expect(valuesOf(both.text)).toEqual({ a: 1, b: 2 });

    const gone = merge(deep(2, 'x', 'x'), doc('state:'), deep(2, 'y', 'x'));
    expect(gone.conflicts.map((c) => c.key)).toEqual(['state']);
  });
});
