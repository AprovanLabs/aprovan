import { describe, expect, it } from 'vitest';
import {
  applyEdits,
  blocksOf,
  DocError,
  parse,
  relink,
  refsOf,
  replaceSection,
  setMeta,
  toBlock,
  updateBlock,
  writeBlock,
  type Block,
} from '../src/index.js';

const first = (s: string) => blocksOf(parse(s).children)[0]!;
const code = (fn: () => unknown): string | undefined => {
  try {
    fn();
  } catch (e) {
    return e instanceof DocError ? e.code : String(e);
  }
  return undefined;
};

describe('applyEdits', () => {
  it('applies edits in any order', () => {
    expect(
      applyEdits('abcdef', [
        { start: 4, end: 5, text: 'E' },
        { start: 0, end: 1, text: 'A' },
      ]),
    ).toBe('AbcdEf');
  });
  it('refuses overlaps', () => {
    expect(
      code(() =>
        applyEdits('abc', [
          { start: 0, end: 2, text: '' },
          { start: 1, end: 3, text: '' },
        ]),
      ),
    ).toBe('invalid');
  });
});

describe('setMeta', () => {
  const src =
    '---\n# about\ntitle:   Old   # note\ntags: [a,   b]\n---\n\nBody  \n';
  it('changes only the keys given', () => {
    expect(setMeta(src, { tags: ['c'] })).toBe(
      '---\n# about\ntitle:   Old   # note\ntags:\n  - c\n---\n\nBody  \n',
    );
    expect(setMeta(src, { id: 'x1' })).toBe(
      src.replace('---\n\n', 'id: x1\n---\n\n'),
    );
    expect(setMeta(src, { title: 'Old' })).toBe(src);
  });
  it('adds and removes frontmatter', () => {
    expect(setMeta('Body\n', { id: 'a' })).toBe('---\nid: a\n---\n\nBody\n');
    expect(setMeta('---\nid: a\n---\n\nBody\n', { id: undefined })).toBe(
      'Body\n',
    );
    expect(setMeta('---\n---\nBody\n', { id: 'a' })).toBe(
      '---\nid: a\n---\nBody\n',
    );
    expect(setMeta('Body\n', {})).toBe('Body\n');
  });
  it('keeps CRLF and handles flow mappings', () => {
    expect(setMeta('---\r\na: 1\r\n---\r\nB\r\n', { b: 2 })).toBe(
      '---\r\na: 1\r\nb: 2\r\n---\r\nB\r\n',
    );
    expect(parse(setMeta('---\n{a: 1}\n---\n', { b: 2 })).meta).toEqual({
      a: 1,
      b: 2,
    });
  });
  it('refuses broken and newer frontmatter', () => {
    expect(code(() => setMeta('---\na: [\n---\n', { b: 1 }))).toBe('invalid');
    expect(code(() => setMeta('---\ndoc: 2\n---\n', { b: 1 }))).toBe(
      'read-only',
    );
  });
});

describe('replaceSection', () => {
  const src = '# T\n\n## One\n\nold\n\n### Sub\n\nx\n\n## Two\n\nkeep\n';
  it('replaces content under a heading', () => {
    expect(replaceSection(src, 'one', 'new')).toBe(
      '# T\n\n## One\n\nnew\n\n## Two\n\nkeep\n',
    );
    expect(replaceSection(src, 'two', '')).toBe(
      '# T\n\n## One\n\nold\n\n### Sub\n\nx\n\n## Two\n',
    );
    expect(code(() => replaceSection(src, 'nope', ''))).toBe('not-found');
  });
});

describe('writeBlock', () => {
  const cases: Block[] = [
    { name: 'Embed', props: { of: 'a.tsx' } },
    {
      name: 'Embed',
      id: 'hero',
      label: 'A [b] *c* _d_ <e> & `f`',
      props: { of: 'a.tsx' },
    },
    {
      name: 'X',
      id: 'odd id',
      props: {
        q: 'say "hi" & \'bye\' {x}',
        nl: 'a\nb',
        e: '',
        amp: '&amp;',
        bs: 'a\\b',
      },
    },
    {
      name: 'X',
      props: {
        n: 3,
        list: [1, { a: null }],
        s: 't',
        id: 'inner',
        'odd key': 'v',
      },
      body: '',
    },
    { name: 'X', props: { s: '```\n:::' }, body: 'text' },
    { name: 'X', props: { o: { s: '```' } }, body: ':::Callout\nin\n:::' },
    { name: 'Callout', props: {}, body: '' },
  ];
  it.each(cases)('round-trips %#', (b) => {
    const doc = parse(writeBlock(b));
    expect(doc.problems).toEqual([]);
    expect(toBlock(blocksOf(doc.children)[0]!)).toEqual(b);
  });
  it('writes inline variables', () => {
    expect(writeBlock({ name: 'var', props: { name: 'x' } }, 'inline')).toBe(
      ':var{name="x"}',
    );
  });
  it('refuses bad names', () => {
    expect(code(() => writeBlock({ name: 'a.b', props: {} }))).toBe('invalid');
  });
});

describe('updateBlock', () => {
  const src = "Before.\n\n::Embed{#e of='a.tsx'  speed=2}\n\nAfter.\n";
  it('edits attributes in place', () => {
    expect(updateBlock(src, 'e', { props: { of: 'b.tsx' } })).toBe(
      src.replace('a.tsx', 'b.tsx'),
    );
    expect(updateBlock(src, 'e', { props: { speed: undefined } })).toBe(
      src.replace('  speed=2', ''),
    );
    expect(updateBlock(src, 'e', { props: { x: '1' } })).toBe(
      src.replace('speed=2', 'speed=2 x="1"'),
    );
    expect(updateBlock(src, 'e', { id: null })).toBe(src.replace('#e ', ''));
    expect(updateBlock(src, 'e', { label: 'Hi' })).toBe(
      src.replace('Embed', 'Embed[Hi]'),
    );
    expect(updateBlock(src, 'e', { props: { of: 'a.tsx' } })).toBe(src);
  });
  it('adds and removes braces', () => {
    expect(updateBlock('::A', first('::A'), { id: 'k' })).toBe('::A{#k}');
    expect(
      updateBlock('::A{x=1 y=2}', first('::A{x=1 y=2}'), {
        props: { x: undefined, y: undefined },
      }),
    ).toBe('::A');
    const s = '::A{x=1 y=2 z=3}';
    expect(
      first(
        updateBlock(s, first(s), {
          props: { x: undefined, y: undefined, w: '4' },
        }),
      ).props,
    ).toEqual({ z: '3', w: '4' });
  });
  it('turns a leaf into a container for structured props', () => {
    const out = updateBlock(src, 'e', { props: { speed: 3 } });
    expect(out).toContain('```yaml props\nspeed: 3\n```');
    expect(first(out).props).toEqual({ of: 'a.tsx', speed: 3 });
  });
  it('edits fenced props and bodies in place', () => {
    const c =
      ':::Chart{#c}\n```yaml props\n# keep\na:   1\nb: 2\n```\n\nOld body.\n:::\n';
    expect(updateBlock(c, 'c', { props: { b: 5 } })).toBe(
      c.replace('b: 2', 'b: 5'),
    );
    expect(updateBlock(c, 'c', { body: 'New.' })).toBe(
      c.replace('Old body.', 'New.'),
    );
    expect(
      first(updateBlock(c, 'c', { props: { a: undefined, b: undefined } }))
        .body,
    ).toBe('Old body.');
    expect(
      first(updateBlock(c, 'c', { body: ':::Callout\nx\n:::' })).children[0]!
        .type,
    ).toBe('block');
    const j = ':::Chart{#c}\n```json props\n{"a":1}\n```\n:::';
    const out = updateBlock(j, 'c', { props: { a: 2 }, body: 'B' });
    expect(out).toContain('```json props');
    expect(toBlock(first(out))).toEqual({
      name: 'Chart',
      id: 'c',
      props: { a: 2 },
      body: 'B',
    });
  });
  it('adds a fence and a body to an empty container', () => {
    const c = ':::Chart{#c}\n:::';
    expect(
      toBlock(first(updateBlock(c, 'c', { props: { a: 1 }, body: 'B' }))),
    ).toEqual({ name: 'Chart', id: 'c', props: { a: 1 }, body: 'B' });
  });
  it('keeps quote prefixes and CRLF', () => {
    const q = '> :::Chart{#c}\r\n> old\r\n> :::\r\n';
    const out = updateBlock(q, 'c', { props: { a: [1] }, body: 'x\n\ny' });
    expect(
      out
        .split('\r\n')
        .slice(0, -1)
        .every((l) => l.startsWith('>')),
    ).toBe(true);
    expect(first(out).props).toEqual({ a: [1] });
    expect(first(out).body).toBe('x\r\n\r\ny');
  });
  it('edits indented and inline blocks', () => {
    const s = '  ::A{#k}';
    expect(updateBlock(s, 'k', { props: { a: 'b' } })).toBe('  ::A{#k a="b"}');
    expect(
      updateBlock('v :var{#k name="a"}', 'k', { props: { name: 'b' } }),
    ).toBe('v :var{#k name="b"}');
  });
  it('refuses missing and broken blocks', () => {
    expect(code(() => updateBlock(src, 'zz', {}))).toBe('not-found');
    expect(code(() => updateBlock(':::A{#k}\nx', 'k', {}))).toBe('invalid');
  });
});

describe('relink', () => {
  const swap = (s: string, to: string) => relink(s, () => to);
  it.each([
    '[a](x.md)',
    '[](x.md)',
    '[*a*]( x.md "t")',
    '![a \\] b](x.md)',
    '[![i](x.md)](x.md)',
    '[r]: x.md\n',
    '> [r]:\n>   x.md\n',
    '::Embed{of=x.md}',
    '---\nlinks: x.md\n---\n',
    '---\ntitle: x.md\nlinks:\n  - "x.md"\n---\n',
    ':::Embed\n```yaml props\nof: x.md\nother: x.md\n```\n:::',
  ])('rewrites %s', (s) => {
    for (const to of ['y.md', 'a b.md', '#frag', 'q"r&s.md']) {
      const out = swap(s, to);
      expect(refsOf(out).map((r) => r.ref)).toEqual(refsOf(s).map(() => to));
      if (s.includes('title') || s.includes('other'))
        expect(out).toContain('x.md');
    }
  });
  it('follows host block props', () => {
    const blocks = {
      Collection: {
        props: {
          properties: {
            of: { type: 'string' as const, format: 'ref' as const },
          },
        },
      },
    };
    expect(relink('::Collection{of="a.md"}', () => 'b.md', { blocks })).toBe(
      '::Collection{of="b.md"}',
    );
  });
  it('leaves autolinks alone', () => {
    expect(swap('<https://a.b> www.c.d', 'x')).toBe('<https://a.b> www.c.d');
  });
});

describe('a leaf that becomes a container', () => {
  const fence = '```yaml props\nn: 1\n```';
  const grow = (s: string): string =>
    updateBlock(
      s,
      blocksOf(parse(s).children).find((b) => b.name === 'Embed')!,
      { props: { n: 1 } },
    );
  it('lengthens the fences around it', () => {
    const out = grow(
      '::::Each\n:::When{bind="x"}\n::Embed{of="a"}\nAfter\n:::\n::::\n',
    );
    expect(out).toBe(
      `:::::Each\n::::When{bind="x"}\n:::Embed{of="a"}\n${fence}\n:::\nAfter\n::::\n:::::\n`,
    );
    expect(parse(out).problems).toEqual([]);
  });
  it('leaves fences that are long enough', () => {
    expect(grow('::::When\n::Embed{of="a"}\n::::')).toBe(
      `::::When\n:::Embed{of="a"}\n${fence}\n:::\n::::`,
    );
  });
  it('works inside a list', () => {
    const out = grow('- x\n\n  ::Embed{of="a"}');
    expect(out).toContain('\n  :::');
    expect(parse(out).problems).toEqual([]);
  });
  it('works inside a quote', () => {
    const out = grow('> :::When\n> ::Embed{of="a"}\n> After\n> :::');
    expect(out.startsWith('> ::::When\n')).toBe(true);
    expect(out.endsWith('> ::::')).toBe(true);
    expect(parse(out).problems).toEqual([]);
  });
});
