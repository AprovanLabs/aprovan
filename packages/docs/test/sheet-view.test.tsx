import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import type { Host } from '../src/index.js';
import { newSheet, parseRange } from '../src/sheet/index.js';
import { load, snapshot } from '../src/data/index.js';
import { readFile } from '../src/index.js';
import { readWidgetDef } from '../src/widgetdef/index.js';
import { startInputs } from '../src/sheetview/dialogs.js';
import { dataOnly } from '../src/sheetview/calc.js';
import { remember } from '../src/view/data.js';
import { SheetEditor, SheetEmbed, sheetViews } from '../src/sheetview/index.js';
import { fillTo, paste, sortRows } from '../src/sheetview/ops.js';
import { DocsProvider, type FileProps } from '../src/view/index.js';

const path = 'b.sheet.yaml';
const text = newSheet({
  names: { top: 'T!$B$2' },
  tabs: [{ id: 't', title: 'T', columns: { B: { format: 'usd' } }, rows: [['item', 'cost'], ['Ads', 4000]], widgets: [{ id: 'w', at: { anchor: 'D1', cols: 4, rows: 8 }, block: { name: 'Embed', props: { of: 'w.tsx', rows: '$t' } } }] }],
});
const host: Host = { files: { list: async () => [], read: async () => ({ text, rev: '1' }), write: async () => ({ rev: '2' }) } };
let seen: FileProps | undefined;
const wrap = (n: React.ReactNode): string =>
  renderToStaticMarkup(
    <DocsProvider host={host} files={[{ path, rev: '1' }, { path: 'w.tsx', rev: '1' }]} views={{ files: [{ live: true, shows: (f) => f.path === 'w.tsx', render: (p) => ((seen = p), <i>live</i>) }] }}>
      {n}
    </DocsProvider>,
  );
const embed = (hash?: string): string => wrap(<SheetEmbed file={{ path }} text={text} hash={hash} inputs={{}} place="inline" />);

test('embeds a sheet as a table', () => {
  expect(sheetViews[0]!.shows({ path })).toBe(true);
  expect(embed()).toContain('$4,000.00');
  expect(seen).toMatchObject({ inputs: { rows: [{ item: 'Ads', cost: 4000 }] }, bound: true });
  expect(embed('top')).toContain('$4,000.00');
  expect(embed('nope')).toContain('nothing called nope');
});

test('draws the editor', () => {
  const html = wrap(<SheetEditor path={path} version={{ text, rev: '1' }} />);
  expect(html).toContain('role="grid"');
  expect(html).toContain('$4,000.00');
  expect(seen).toMatchObject({ bound: true, place: 'card', placement: { from: path, id: 'w' } });
});

test('fills, pastes, and sorts', () => {
  const g = parseRange;
  expect(fillTo([[1, '=A1'], [3, '=A2']], g('A1:B2')!, g('A1:B3')!)).toEqual([[2, 0, 5], [2, 1, '=A3']]);
  expect(paste([['=A1']], g('B2:B3')!, g('B1')!).edits).toEqual([[1, 1, '=A2'], [2, 1, '=A3']]);
  expect(sortRows([[2], [1]], [[2], [1]], g('A1:A2')!, 0, false)).toEqual([[0, 0, 1], [1, 0, 2]]);
});

test('loads data through the host so values keep their origin', () => {
  const src = dataOnly(readFile(path, text)!);
  const d = load(src, path, snapshot({ [path]: text }));
  remember(`${path}\0${src}`, { ...d, derived: { t: [] } });
  seen = undefined;
  wrap(<SheetEditor path={path} version={{ text, rev: '1' }} />);
  expect(seen).toMatchObject({ inputs: { rows: [{ item: 'Ads', cost: 4000 }] }, bound: true });
});

test('shows a floating chart title once', () => {
  const src = newSheet({ tabs: [{ id: 't', title: 'T', rows: [['item', 'cost'], ['Ads', 4]], widgets: [{ id: 'c', at: { anchor: 'D1', cols: 4, rows: 8 }, block: { name: 'Chart', props: { items: '$t', title: 'Spend' } } }] }] });
  const html = wrap(<SheetEditor path={path} version={{ text: src, rev: '1' }} />);
  expect(html).toContain('docs-chart');
  expect(html.match(/>Spend</g)).toHaveLength(1);
});

test('starts a widget with the inputs it requires', () => {
  const def = readWidgetDef({ inputs: { rows: { type: 'table', required: true }, n: { type: 'number', required: true }, k: { type: 'string', required: true, enum: ['a'] }, opt: { type: 'number' } } });
  expect(startInputs(def, { table: 't', cell: 'top' })).toEqual({ rows: '$t', n: '$top', k: 'a' });
  expect(startInputs(def, {})).toEqual({ rows: [], n: 0, k: 'a' });
});

test('keeps the whole source when data reads back a widget', () => {
  const src = 'doc: 1\ndata:\n  o: "#w.sum"\nsheet:\n  tabs:\n    - { id: t, title: T }\n';
  expect(dataOnly(readFile(path, src)!)).toBe(src);
});
