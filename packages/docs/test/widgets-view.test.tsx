import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { parse, blocksOf, type Host } from '../src/index.js';
import { DocsProvider, Document, type FileProps } from '../src/view/index.js';
import { routeAt } from '../src/view/render.js';
import { readWidgetDef } from '../src/widgetdef/index.js';
import { useSeat, type Seat } from '../src/widgets/index.js';

test('draws charts', () => {
  for (const kind of ['bar', 'line', 'area']) {
    const html = renderToStaticMarkup(<Document doc={`:::Chart{kind="${kind}" title="Sales"}\n\`\`\`yaml props\nitems: [{m: Jan, a: 3, b: -2}, {m: Feb, a: 5, b: 1}]\n\`\`\`\n:::\n`} />);
    expect(html).toContain('<svg');
    expect(html).toContain('Sales');
    expect(html).not.toContain('NaN');
  }
  expect(renderToStaticMarkup(<Document doc={':::Chart{items="$nope"}\nLater\n:::\n'} />)).toContain('Later');
});

test('prepares a seat', () => {
  const def = readWidgetDef({ title: 'W', description: 'About', inputs: { n: { type: 'number', editable: true } } });
  const host: Host = { files: { list: async () => [], read: async () => ({ text: '', rev: '1' }), write: async () => ({ rev: '2' }) } };
  let seat: Seat | undefined;
  const View = (p: FileProps) => <>{(seat = useSeat(p, def)).fallback}</>;
  const html = renderToStaticMarkup(
    <DocsProvider host={host} files={[{ path: 'w.tsx' }, { path: 'd.md', rev: '1' }]} views={{ files: [{ live: true, shows: (f) => f.path === 'w.tsx', render: View }] }}>
      <Document path="d.md" doc={{ text: '::Embed{of="w.tsx" n="3"}', rev: '1' }} />
    </DocsProvider>,
  );
  expect(html).toContain('About');
  expect(seat!.inputs).toMatchObject({ n: 3, __widget: { layout: 'flow', mode: 'view', writable: ['n'] } });
});

test('holds updates while presenting', () => {
  const src = '::Embed{of="w.tsx" n="1"}\n';
  const r = routeAt(src, blocksOf(parse(src).children)[0]!, 0, { n: 2 }, { n: { type: 'number' } }, parse, { present: true });
  expect(r).toEqual({ source: src, visit: {}, held: { n: 2 } });
});
