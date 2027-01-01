import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { Host } from '../src/index.js';
import { clock, step } from '../src/stage/show.js';
import { readDeck } from '../src/deck/model.js';
import { Deck, DocsProvider, Document, Excerpt, type FileProps } from '../src/view/index.js';

const host: Host = {
  files: { list: async () => [], read: async () => ({ text: '', rev: '1' }), url: (p) => `/m/${p}` },
};
const seen: FileProps[] = [];
const show = (node: ReactNode): string =>
  renderToStaticMarkup(
    <DocsProvider
      host={host}
      files={['a.slides.md', 'w.tsx', 'i.png'].map((path) => ({ path }))}
      views={{ files: [{ live: true, shows: (f) => f.path === 'w.tsx', render: (p) => (seen.push(p), <i>live</i>) }] }}
    >
      {node}
    </DocsProvider>,
  );

const src = `---
deck: { theme: dark, numbers: true, logo: i.png }
---

# Talk

## One

::Slide{#one layout=split}

Left

:::Area{slot=right}
::Embed{of="w.tsx"}
:::

## Two

::Slide{hidden}

## Three

x
`;

test('draws a staged deck', () => {
  seen.length = 0;
  const html = show(<Deck path="a.slides.md" doc={src} index={1} />);
  expect(html).toContain('Slide 2: One');
  expect(html).toContain('data-scheme="dark"');
  expect(html).toContain('2 / 3');
  expect(html).toContain('/m/i.png');
  expect(seen[0]).toMatchObject({ place: 'card', context: { layout: 'box', width: 524, height: 472, mode: 'view', theme: { scheme: 'dark' } } });
  expect(seen[0]!.update).toBeUndefined();
});

test('keeps changes for the session while presenting', async () => {
  seen.length = 0;
  const html = show(<Deck path="a.slides.md" doc={src} index={1} presenting />);
  expect(html).toContain('Presenting Talk');
  expect(seen[0]!.context?.mode).toBe('present');
  await seen[0]!.update!({ n: 2 }, { n: { type: 'number' } });
  await expect(seen[0]!.update!({ n: 'x' }, { n: { type: 'number' } })).rejects.toThrow();
});

test('skips hidden slides', () => {
  const d = readDeck(src)!;
  expect(step(d, 1, 1)).toBe(3);
  expect(step(d, 3, -1)).toBe(1);
  expect(step(d, 3, 1)).toBe(3);
  expect(clock(3_725_000)).toBe('1:02:05');
});

test('outside a staged deck', () => {
  const html = show(<Document doc={'::Slide{layout=split}\n\n:::Area{slot=right}\nInside\n:::'} />);
  expect(html).toContain('Inside');
  expect(html).not.toContain('no block');
  expect(show(<Deck doc={'# A\n\n## B'} />)).toContain('k-slide');
  expect(show(<Excerpt doc={src} section="one" />)).toContain('Left');
});
