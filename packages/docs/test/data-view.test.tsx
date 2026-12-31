import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { load, snapshot } from '../src/data/index.js';
import { parse, type Host } from '../src/index.js';
import { keyOf, remember, stampOf } from '../src/view/data.js';
import { DocsProvider, Document } from '../src/view/index.js';

const host: Host = {
  files: {
    list: async () => [],
    read: async () => ({ text: '', rev: '1' }),
    url: (p) => `/m/${p}`,
  },
  href: (p) => `/${p}`,
};
const doc = `---
data:
  team: team.json
  notes: { files: notes/*.md }
  pics: { files: '*.png' }
  lost: nope.json
---
Lead: :var{name="team.lead"}

::Table{data="$notes" columns="title, tags"}

:::Each{items="$notes"}

- [Go {{item.title}}]({{item.ref}})

::Embed{of="$item.ref"}

:::

:::Each{items="$pics"}

![{{item.name}}]({{item.ref}})

:::

::Embed{of="$team.ref"}
`;
const tree = {
  'd/a.md': doc,
  'd/team.json': '{"lead":"Ada","ref":"b.md","path":"d/b.md","kind":"document","meta":{}}',
  'd/b.md': '# B',
  'd/notes/n.md': '---\ntitle: Note\ntags: [x, y]\n---\n',
  'd/p.png': '',
};
const show = (): string =>
  renderToStaticMarkup(
    <DocsProvider
      host={host}
      files={Object.keys(tree).map((path) => ({ path }))}
    >
      <Document
        path="d/a.md"
        doc={doc}
      />
    </DocsProvider>,
  );

test('draws loaded data and follows only granted references', () => {
  expect(show()).toContain('Loading…');
  remember(keyOf('d/a.md', parse(doc)), load(doc, 'd/a.md', snapshot(tree)));
  const html = show();
  expect(html).toContain('Ada');
  expect(html).toContain('href="/d/notes/n.md"');
  expect(html).toContain('x, y');
  expect(html).toContain('Go Note');
  expect(html).toContain('Embedded d/notes/n.md');
  expect(html).toContain('src="/m/d/p.png"');
  expect(html).toContain('nope.json');
  expect(html).not.toContain('Embedded d/b.md');
});

test('notices only changes that matter', () => {
  const deps = { files: ['a.json'], folders: ['n'] };
  const at = (a: string, n: string, o: string) =>
    stampOf(
      [
        { path: 'a.json', rev: a },
        { path: 'n/x.md', rev: n },
        { path: 'o.md', rev: o },
      ],
      deps,
    );
  expect(at('1', '1', '2')).toBe(at('1', '1', '1'));
  expect(at('2', '1', '1')).not.toBe(at('1', '1', '1'));
  expect(at('1', '2', '1')).not.toBe(at('1', '1', '1'));
});
