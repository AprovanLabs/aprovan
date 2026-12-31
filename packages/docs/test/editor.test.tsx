import { expect, test } from 'vitest';
import { parse, setValue, type Doc } from '../src/index.js';
import { check } from '../src/editor/schema.js';
import { load, pasted, rehead, retitle, save, write } from '../src/editor/source.js';

const how = { read: (s: string) => parse(s, { lenient: true }) };
const src = `---
state:
  a: { saved: true, values: [x, y] }
---

# Title

Some *text* and [a link](b.md).

* one
* two

::Choice{bind="a" options=["x", "y"]}

:::Callout{tone="good"}
Inside
:::

| a | b |
| - | - |
| 1 | 2 |
`;

test('keeps untouched source', () => {
  const l = load(src, check, true, how);
  expect(l.title).toBe('Title');
  expect(l.doc.content!.map((n) => n.type)).toEqual([
    'paragraph',
    'bulletList',
    'raw',
    'callout',
    'table',
  ]);
  expect(save(l, l.doc)).toBe(src);
  const { at } = write(l, l.doc);
  expect(src.slice(at[2]!)).toMatch(/^::Choice/u);
  const edited = structuredClone(l.doc);
  edited.content![0]!.content![0]!.text = 'More ';
  expect(save(l, edited)).toBe(src.replace('Some ', 'More '));
  expect(save(retitle(l, 'New'), l.doc)).toBe(src.replace('# Title', '# New'));
});

test('takes a saved answer without reloading', () => {
  const l = load(src, check, true, how);
  const next = setValue(src, 'a', 'y');
  const r = rehead(l, src, next, how.read)!;
  expect(save(r, l.doc)).toBe(next);
  expect(rehead(l, src, `${src}\nmore\n`, how.read)).toBeUndefined();
});

test('hides what the host hides and keeps it', () => {
  const text = 'a\n\n::Old\n\nb\n';
  const hide = (nodes: Doc['children']) =>
    new Set(nodes.filter((n) => n.type === 'block'));
  const l = load(text, check, false, { ...how, hide });
  expect(l.doc.content).toHaveLength(2);
  expect(save(l, l.doc)).toBe(text);
  expect(pasted('- a\n- b', check)?.[0]?.type).toBe('bulletList');
});
