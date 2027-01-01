import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, expect, test } from 'vitest';
import { load, snapshot } from '../src/data/index.js';
import { registerTypes, type Host } from '../src/index.js';
import { remember } from '../src/view/data.js';
import { DocsProvider, FileScope, Placed, TypedView, type FileProps } from '../src/view/index.js';

afterAll(() => registerTypes('v', []));

test('places blocks in a typed file', () => {
  registerTypes('v', [
    {
      name: 'board2',
      label: 'B',
      version: 1,
      encoding: 'yaml',
      schema: { type: 'object', properties: { items: { type: 'array', key: 'id', items: { type: 'object', properties: { block: { format: 'block' } } } } } },
    },
  ]);
  const src = 'doc: 1\ntitle: T\nimport: { W: ./w.tsx }\ndata: { x: x.json }\nboard2:\n  items:\n    - { id: a, title: Alpha, block: { name: W, props: { n: $x } } }\n';
  const tree = { 'f.board2.yaml': src, 'x.json': '7', 'w.tsx': '' };
  remember(`f.board2.yaml\0${src}`, load(src, 'f.board2.yaml', snapshot(tree)));
  const host: Host = { files: { list: async () => [], read: async (p) => ({ text: tree[p as 'x.json'], rev: '1' }) } };
  let seen: FileProps | undefined;
  const html = renderToStaticMarkup(
    <DocsProvider
      host={host}
      files={Object.keys(tree).map((path) => ({ path, rev: '1' }))}
      views={{ files: [{ live: true, shows: (f) => f.path === 'w.tsx', render: (p) => ((seen = p), <i>live</i>) }] }}
    >
      <FileScope path="f.board2.yaml" source={src}>
        <Placed id="a" block={{ name: 'W', props: { n: '$x' } }} context={{ layout: 'box' }} />
      </FileScope>
    </DocsProvider>,
  );
  expect(html).toContain('live');
  expect(seen).toMatchObject({ inputs: { n: 7 }, bound: true, place: 'card', placement: { from: 'f.board2.yaml', id: 'a' } });
  expect(seen!.update).toBeUndefined();
  expect(renderToStaticMarkup(<TypedView path="f.board2.yaml" source={src} />)).toContain('Alpha');
});
