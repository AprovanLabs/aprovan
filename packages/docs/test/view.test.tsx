import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { blocksOf, parse, type Host } from '../src/index.js';
import { updateAt } from '../src/view/render.js';
import {
  Deck,
  DocsProvider,
  Document,
  Excerpt,
  type Views,
} from '../src/view/index.js';
import { blockCalls, Scheduler, Slots, widgets } from '../src/widgets/index.js';

const host: Host = {
  files: {
    list: async () => [],
    read: async () => ({ text: '', rev: '1' }),
    url: (p) => `/m/${p}`,
  },
  href: (p, h) => `/${p}${h ? `#${h}` : ''}`,
};
const files = ['d/a.md', 'd/b.md', 'd/i.png', 'd/w.tsx'].map((path) => ({
  path,
}));
const show = (node: ReactNode, views?: Views): string =>
  renderToStaticMarkup(
    <DocsProvider
      host={host}
      files={files}
      views={views}
    >
      {node}
    </DocsProvider>,
  );

test('draws markdown, variables, and core blocks', () => {
  const html = show(
    <Document
      path="d/a.md"
      title="T"
      doc={`---
state:
  n: { type: number, default: 1200 }
---
# T

Hello {{n}} :var{name="n" format="integer"} [b](b.md#x) [bad](javascript:alert(1)) ![i](i.png) ![o](https://e.com/o.png)

<script>alert(1)</script>

## Part

:::When{bind="n" is="1200"}
shown
:::

:::Each{items="p,q"}
- {{item}}
:::
`}
      overlays={{ part: { color: '#ff0000', mark: 'MARK', after: 'AFTER' } }}
    />,
  );
  expect(html).not.toContain('<h1>');
  expect(html).toContain('Hello 1200');
  expect(html).toContain('1,200');
  expect(html).toContain('href="/d/b.md#x"');
  expect(html).not.toContain('javascript:');
  expect(html).toContain('src="/m/d/i.png"');
  expect(html).not.toContain('e.com');
  expect(html).toContain('&lt;script&gt;');
  expect(html).toContain('data-section="part"');
  for (const t of ['MARK', 'AFTER', 'shown', '<p>q</p>'])
    expect(html).toContain(t);
});

test('embeds, host blocks, and fallbacks', () => {
  const { view, pause } = widgets({ mount: () => new Promise(() => {}) });
  const views: Views = {
    files: [view],
    pause,
    blocks: {
      Hi: {
        props: { type: 'object', properties: { n: { type: 'number' } } },
        render: ({ props }) => <i>{typeof props['n']}</i>,
      },
    },
  };
  const html = show(
    <Document
      path="d/a.md"
      doc={
        '::Hi{n="2"}\n\n::Embed{of="w.tsx"}\n\n:::Other\nfallback text\n:::\n\n::Gone\n\n::Embed{of="no.md"}\n'
      }
    />,
    views,
  );
  expect(html).toContain('<i>number</i>');
  expect(html).toContain('aria-label="Embedded d/w.tsx"');
  expect(html).toContain('fallback text');
  expect(html).toContain('no block called Gone');
  expect(html).toContain('no page no.md');
});

test('excerpts and decks', () => {
  expect(
    show(
      <Excerpt
        doc={'## A\n\none\n\n## B\n\ntwo'}
        section="b"
      />,
    ),
  ).toContain('<p>two</p>');
  const deck = show(
    <Deck
      doc={'# D\n\n## Two\n\nx'}
      index={1}
    />,
  );
  expect(deck).toContain('Slide 2: Two');
});

test('limits live widgets', () => {
  const slots = new Slots(1);
  const a = {};
  let again = 0;
  const retry = (): void => void again++;
  expect(slots.claim(a, retry)).toBe(true);
  expect(slots.claim({}, retry)).toBe(false);
  slots.release(a, () => {});
  expect(again).toBe(1);
  const s = new Scheduler();
  const spots = [0, 1, 2].map((i) => ({
    id: `${i}`,
    x: i * 300,
    y: 0,
    width: 300,
    height: 300,
  }));
  s.choose('0');
  s.plan(spots, { left: 0, top: 0, right: 900, bottom: 300, zoom: 1 }, 2);
  expect(spots.filter((p) => s.runs(p.id))).toHaveLength(2);
  expect(s.runs('0')).toBe(true);
});

test('saved answers, options, and lists', () => {
  const doc = `---
state:
  a: { saved: true, label: Which?, values: [x, y], default: y, labels: { x: Ex } }
  b: { type: list, saved: true, values: [p, q], value: [q] }
  c: { type: string, saved: true }
---
::Option{bind="a" value="x"}

::Option{bind="a" value="y"}

::Choice{bind="b"}

::Input{bind="c" multiline}

:var{name="b"}
`;
  const html = show(
    <Document
      path="d/a.md"
      doc={doc}
    />,
  );
  expect(html).toContain('aria-label="Choose Ex"');
  expect(html).toContain('Recommended');
  expect(html).toContain('<textarea');
  expect(html).toContain('disabled');
  expect(html.match(/checked=""/g)).toHaveLength(1);
  expect(html).toContain('<span class="doc-var">q</span>');
  const open = show(
    <Document
      path="d/a.md"
      doc={doc}
      writer={{ write: async () => {}, flush: () => {} }}
    />,
  );
  expect(open).not.toContain('disabled');
});

test('marks passages and blocks', () => {
  const doc = 'one\n\ntwo\n\n::Toggle{#t bind="z"}\n';
  const html = show(
    <Document
      doc={doc}
      overlays={{ t: { after: 'ONBLOCK' } }}
      marks={[
        { start: 0, end: 0, after: 'GONE' },
        { start: 5, end: 8, className: 'added' },
      ]}
    />,
  );
  expect(html.indexOf('GONE')).toBeLessThan(html.indexOf('one'));
  expect(html).toContain('doc-mark added"><p>two</p>');
  expect(html).toContain('ONBLOCK');
});

test('saves inputs on the block they came from', () => {
  const one = '::Embed{of="w.tsx" layout="list"}';
  const src = `${one}\n\n::Embed{of="x.tsx"}\n\n${one}\n`;
  const was = blocksOf(parse(src).children)[2]!;
  const editable = { layout: { enum: ['list', 'grid'] } };
  const save = (nth: number, layout = 'grid') =>
    updateAt(src, was, nth, { layout }, editable);
  expect(save(1)).toBe(src.slice(0, -one.length - 1) + one.replace('list', 'grid') + '\n');
  expect(() => save(2)).toThrow('no longer');
  expect(() => save(0, 'nope')).toThrow();
});

test('refuses input saves that no one asked for', async () => {
  const calls = (o: object) =>
    blockCalls({
      editable: { a: { type: 'number' } },
      connected: false,
      frame: () => undefined,
      update: () => async () => undefined,
      ...o,
    })('update', { props: { a: 1 } });
  await expect(calls({ connected: true })).rejects.toThrow('connections');
  await expect(calls({ editable: undefined })).rejects.toThrow('Declare');
  await expect(calls({ update: () => undefined })).rejects.toThrow('embedded');
  await expect(calls({})).rejects.toThrow('after the person');
});
