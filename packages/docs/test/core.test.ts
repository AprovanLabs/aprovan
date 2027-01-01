import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  anchor,
  blocksOf,
  callService,
  CORE_BLOCKS,
  fill,
  format,
  formatRef,
  isShown,
  lookup,
  parse,
  propsOf,
  resolveRef,
  resolveValue,
  revOf,
  setMeta,
  sourceOf,
  toPlain,
  validate,
} from '../src/index.js';

describe('parse', () => {
  it('keeps offsets exact after a byte order mark', () => {
    const doc = parse('\uFEFF# Hi\n\n::A');
    expect(doc.children.map((n) => sourceOf(doc, n).trim())).toEqual([
      '# Hi',
      '::A',
    ]);
    const meta = parse('\uFEFF---\na: 1\n---\nhi');
    expect(meta.meta).toEqual({ a: 1 });
    expect(sourceOf(meta, meta.children[0]!)).toBe('hi');
    expect(setMeta(meta, { b: 2 })).toBe('\uFEFF---\na: 1\nb: 2\n---\nhi');
  });
  it('survives hostile input', () => {
    const bomb = `---\na: &a [x, x, x, x, x, x, x, x, x]\n${'bcdefgh'
      .split('')
      .map(
        (c, i, l) =>
          `${c}: &${c} [${Array(9)
            .fill(`*${i ? l[i - 1] : 'a'}`)
            .join(', ')}]`,
      )
      .join('\n')}\n---\n`;
    expect(parse(bomb).problems[0]?.code).toBe('frontmatter');
    expect(parse('---\na: &a [*a]\n---\n').problems[0]?.code).toBe(
      'frontmatter',
    );
    for (const n of [90, 3000]) {
      const deep = parse('>'.repeat(n) + ' x');
      expect(deep.children.length).toBe(1);
      toPlain(deep);
      validate(deep);
    }
    const p = parse('---\n__proto__: {polluted: true}\n---\n');
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
    expect(Object.getPrototypeOf(p.meta)).toBe(Object.prototype);
    expect(parse('---\na: .inf\n---\n').meta).toEqual({ a: null });
  });
  it('finds anchors', () => {
    const doc = parse('## Intro\n\ntext\n\n::A{#spot}\n');
    expect(sourceOf(doc, anchor(doc, 'intro')!)).toContain('text');
    expect(sourceOf(doc, anchor(doc, 'spot')!)).toBe('::A{#spot}');
    expect(anchor(doc, 'none')).toBeUndefined();
  });
});

describe('refs', () => {
  it('round-trips awkward paths', () => {
    for (const p of [
      'a b.md',
      'c:d.md',
      'x(1)#?.md',
      '100%.md',
      'é/ü.md',
      "it's.md",
    ]) {
      expect(resolveRef('dir/f.md', formatRef('dir/f.md', p))).toEqual({
        type: 'local',
        path: p,
      });
      expect(resolveRef('f.md', formatRef('f.md', p, { hash: 'h i' }))).toEqual(
        { type: 'local', path: p, hash: 'h i' },
      );
    }
    expect(formatRef('a.md', 'a.md', { hash: 's' })).toBe('#s');
    expect(formatRef('a.md', 'b/c.md', { rooted: true })).toBe('/b/c.md');
  });
  it('refuses disguised schemes', () => {
    expect(resolveRef('a.md', 'java\tscript:x')).toEqual({
      type: 'invalid',
      reason: 'unsafe',
    });
  });
});

describe('values', () => {
  const v = { n: 1234, s: 'x', o: { list: [{ k: true }] } };
  it('reads paths safely', () => {
    expect(lookup(v, 'o.list[0].k')).toBe(true);
    expect(lookup(v, 'o.toString')).toBeUndefined();
    expect(lookup(v, 'o.list.length')).toBeUndefined();
  });
  it('resolves props', () => {
    expect(
      resolveValue({ a: '$n', b: ['$$n', '$0.50', '$zz', 'v={{s}}'] }, v),
    ).toEqual({ a: 1234, b: ['$n', '$0.50', '$zz', 'v=x'] });
    expect(fill('{{ o.none }} {{zz}}', v)).toBe('— {{zz}}');
  });
  it('formats', () => {
    expect([
      format(1234567, 'integer'),
      format(-1500, 'number'),
      format(0.5, 'usd'),
      format(2.25, 'ratio'),
      format(3.14159, 'number'),
    ]).toEqual(['1,234,567', '-1,500', '$0.5000', '2.3×', '3.14']);
  });
  it('converts props by definition', () => {
    expect(
      propsOf({ name: 'Slider', props: { bind: 'n', min: '2' } }, v),
    ).toEqual({ bind: 'n', min: 2 });
    expect(
      propsOf(
        { name: 'Choice', props: { bind: 's', options: '["a","b"]' } },
        v,
      )['options'],
    ).toEqual(['a', 'b']);
    expect(propsOf({ name: 'Embed', props: { of: '$s', x: '$s' } }, v)).toEqual(
      { of: '$s', x: 'x' },
    );
    const extra = {
      Host: { props: { properties: { on: { type: 'boolean' as const } } } },
    };
    expect(propsOf({ name: 'Host', props: { on: '' } }, v, extra)).toEqual({
      on: true,
    });
  });
  it('evaluates When', () => {
    const w = (props: Record<string, string>) =>
      isShown({ name: 'When', props }, { on: true, off: false });
    expect([
      w({ value: '$on' }),
      w({ value: '$off' }),
      w({ bind: 'off', is: 'false' }),
      w({ bind: 'nope', is: 'false' }),
    ]).toEqual([true, false, true, true]);
  });
});

describe('host blocks', () => {
  it('cannot replace core blocks and can add their own', () => {
    const blocks = { Embed: {}, Mine: { props: { required: ['a'] } } };
    expect(
      validate('::Embed\n\n::Mine', { blocks }).map((p) => p.code),
    ).toEqual(['prop', 'prop']);
    expect(
      toPlain('::Mine{a="1"}', {
        blocks,
        fallback: (_b, p) => `got ${String(p['a'])}`,
      }),
    ).toBe('got 1\n');
  });
  it('reports missing services', async () => {
    await expect(callService({}, 'store', 'get')).rejects.toMatchObject({
      code: 'unavailable',
    });
    await expect(
      callService({ services: { store: async (op) => op } }, 'store', 'get'),
    ).resolves.toBe('get');
  });
});

describe('toPlain', () => {
  it('handles lists and tight neighbours', () => {
    expect(toPlain('- ::Embed{of="a.md"}\n- b\n')).toBe(
      '- [a.md](a.md)\n- b\n',
    );
    expect(toPlain('a\n::Embed{of="a.md"}\nb\n')).toBe('a\n[a.md](a.md)\nb\n');
    expect(
      blocksOf(
        parse(toPlain('::Toggle{bind="x"}\n\n:::notes\nn\n:::\n\nend'))
          .children,
      ),
    ).toEqual([]);
  });
});

describe('revOf', () => {
  it('matches SHA-256', () => {
    for (const s of [
      '',
      'abc',
      'x'.repeat(55),
      'y'.repeat(56),
      'z'.repeat(1000),
      'é € 😀 \ud800',
    ])
      expect(revOf(s)).toBe(
        createHash('sha256').update(s).digest('hex').slice(0, 12),
      );
    const bytes = new Uint8Array([0, 255, 7]);
    expect(revOf(bytes)).toBe(
      createHash('sha256').update(bytes).digest('hex').slice(0, 12),
    );
  });
});

it('publishes the core block definitions', () => {
  const file = new URL('../spec/core-blocks.json', import.meta.url);
  // Blocks added with a document type are published in spec/blocks/.
  const more = new URL('../spec/blocks/', import.meta.url);
  const extra = Object.assign(
    {},
    ...(existsSync(more) ? readdirSync(more) : [])
      .filter((f) => f.endsWith('.json'))
      .map((f) => JSON.parse(readFileSync(new URL(f, more), 'utf8'))),
  ) as Record<string, unknown>;
  if (process.env['UPDATE_FIXTURES'] === '1')
    writeFileSync(
      file,
      `${JSON.stringify(Object.fromEntries(Object.entries(CORE_BLOCKS).filter(([k]) => !(k in extra))), null, 2)}\n`,
    );
  expect({ ...JSON.parse(readFileSync(file, 'utf8')), ...extra }).toEqual(CORE_BLOCKS);
});
