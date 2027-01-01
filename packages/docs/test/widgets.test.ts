import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { boundAt, loadAsync, snapshot } from '../src/data/index.js';
import { readEditable, routeIn, toPlain, type Props } from '../src/index.js';
import { checkOutputs, computes, editableOf, fallbackOf, mayCall, outputKey, prepareInputs, readWidgetDef, WIDGET_RUNTIME, widgetEvaluator, widgetOf } from '../src/widgetdef/index.js';

const cases = JSON.parse(readFileSync(new URL('../spec/fixtures/widgets/defs.json', import.meta.url), 'utf8'));
for (const c of cases)
  it(c.name, () => {
    if (c.error) expect(() => readWidgetDef(c.def)).toThrow(c.error);
    else expect(prepareInputs(readWidgetDef(c.def), c.props)).toEqual(c.expect);
  });

const SRC = `// export const widget = nope
import { useState } from 'react';
export const widget = {
  api: 1,
  title: 'Forecast', // a comment
  description: "Projects spend.",
  inputs: {
    sales: { type: 'table', required: true, columns: { item: 'string', cost: 'number' } },
    growth: { type: 'number', default: 0.5, minimum: -0.5, maximum: 1, editable: true },
  },
  outputs: { total: { type: 'number' }, projected: { type: 'table' } },
  size: { width: 560, height: 320, min: [240, 160] },
  uses: { tools: ['github.issues'], tasks: false },
  fallback: { name: 'Table', props: { data: '$projected' } },
  examples: [{ sales: [{ item: 'Ads', cost: 4_000 }] }],
} as const;
export function compute({ sales, growth }) { return { total: 1, projected: [] }; }
export default function F() { return <p>don't</p>; }
`;

describe('definitions', () => {
  it('reads source without running it', () => {
    const w = widgetOf(SRC);
    expect(w.problem).toBeUndefined();
    expect(w).toMatchObject({ computes: true, view: true, def: { title: 'Forecast', store: 'placement' } });
    expect(w.def!.examples[0]).toEqual({ sales: [{ item: 'Ads', cost: 4000 }] });
    expect(readEditable(editableOf(w.def!))).toEqual({ growth: { type: 'number', minimum: -0.5, maximum: 1 } });
    expect(mayCall(w.def!, 'github.issues.list')).toBe(true);
    expect(mayCall(w.def!, 'github.repos.list')).toBe(false);
  });
  it('keeps older widgets', () => {
    const w = widgetOf("export const editable = { a: { type: 'number' } };\nexport default () => null");
    expect(w).toEqual({ computes: false, view: true, editable: { a: { type: 'number' } } });
    expect(computes('export function compute() {}')).toBe(false);
  });
  it('refuses computed declarations and missing compute', () => {
    expect(widgetOf('export const widget = { title: x };').problem).toMatch('plain values');
    expect(widgetOf("export const widget = { outputs: { a: {} } };").problem).toMatch('compute');
    expect(widgetOf("export const widget = {};\nexport const editable = { a: {} };").problem).toMatch('editable');
  });
  it('checks outputs', () => {
    const d = widgetOf(SRC).def!;
    expect(checkOutputs(d, { total: 3 })).toEqual({ total: 3, projected: null });
    expect(() => checkOutputs(d, { total: '3' })).toThrow();
    expect(() => checkOutputs(d, { more: 1 })).toThrow('more');
  });
});

describe('fallbacks', () => {
  const d = widgetOf(SRC).def!;
  const rows = [{ item: 'a', cost: 1 }];
  it('follows the order', () => {
    expect(fallbackOf({ body: 'Hi' }, d, {})).toEqual({ body: 'Hi' });
    expect(fallbackOf({}, d, { projected: rows })).toEqual({ block: { name: 'Table', props: { data: rows } } });
    expect(fallbackOf({}, d, { total: 5 })).toEqual({ block: { name: 'Metrics', props: { items: [{ label: 'total', value: 5 }] } } });
    expect(fallbackOf({}, d, { sales: rows })).toEqual({ block: { name: 'Table', props: { data: rows } } });
    expect(fallbackOf({}, d, {})).toEqual({ block: { name: 'Callout', props: { title: 'Forecast' }, body: 'Projects spend.' } });
    expect(fallbackOf({}, undefined, {})).toBeUndefined();
  });
});

describe('compute', () => {
  const run = widgetEvaluator(async (_j, i) => ({ total: (i['sales'] as Props[]).length * (i['growth'] as number), projected: i['sales'] }));
  const doc = '---\nstate: { g: { type: number, default: 1 } }\nimport: { F: ./f.tsx }\ndata:\n  s: s.json\n  t: "#m.total"\n---\n::F{#m sales="$s" growth="$g"}\n\n::F{sales="$s"}\n';
  const files = snapshot({ 'd.md': doc, 'f.tsx': SRC, 's.json': '[{"item":"a","cost":1}]', 'o.md': '---\ndata: { x: d.md#m.total }\n---\n' });
  it('feeds data in the same and other files', async () => {
    const r = await loadAsync(doc, 'd.md', files, { g: 0.25 }, { evaluators: { widget: run }, outputs: true });
    expect(r.problems).toEqual([]);
    expect(r.values['t']).toBe(0.25);
    expect(r.uses).toContain('g');
    expect(r.outputs[outputKey('', { name: 'F', props: { sales: '$s' } })]!['total']).toBe(0.5);
    const o = await loadAsync(files.text('o.md')!, 'o.md', files, {}, { evaluators: { widget: run } });
    expect(o.values['x']).toBe(1);
    expect(o.deps.files).toContain('f.tsx');
  });
  it('hides thrown text', async () => {
    const seen: string[] = [];
    const bad = widgetEvaluator(async () => { throw new Error('secret'); }, (_j, w) => seen.push(w));
    const r = await loadAsync(doc, 'd.md', files, {}, { evaluators: { widget: bad } });
    expect(r.values['t']).toBeNull();
    expect(JSON.stringify(r.problems)).not.toContain('secret');
    expect(seen).toEqual(['secret']);
  });
});

it('routes unsaved bindings to the visit', () => {
  const r = routeIn('d.md', '---\nstate: { g: { type: number } }\n---\n::Embed{#m of="f.tsx" growth="$g"}\n', 'm', { growth: 1 }, { growth: { type: 'number' } });
  expect(r.visit).toEqual({ g: 1 });
});

it('writes charts as tables', () => {
  expect(toPlain(':::Chart{title="T" format="integer"}\n```yaml props\nitems: [{m: Jan, v: 1200}]\n```\n:::\n')).toBe('**T**\n\n| m | v |\n| --- | --- |\n| Jan | 1,200 |\n');
});

it('tells which placements read data', () => {
  const src = '---\nstate: { g: { type: number } }\ndata: { s: s.json }\n---\n::F{#a x="$s.y"}\n\n::F{#b x="$g" y="1"}\n\n::F{#c x="is {{s.y}}"}\n\n:::Each{items="$s"}\n::F{#d x="$item"}\n:::\n';
  expect(['a', 'b', 'c', 'd', 'e'].map((i) => boundAt('d.md', src, i))).toEqual([true, false, true, true, undefined]);
});

it('wraps the component in a frame', async () => {
  const C = (): null => null;
  const react = { createContext: (v: unknown) => ({ v }), useContext: (c: { v: unknown }) => c.v };
  const calls: unknown[] = [];
  const window = {
    innerWidth: 500,
    __patchwork: { modules: { react } as Record<string, any>, call: async (...a: unknown[]) => (calls.push(a), { error: { code: 'conflict', message: 'no' } }) },
    __patchworkDefine: { factory: null as any, define(f: unknown) { this.factory = f; } },
  };
  new Function('window', WIDGET_RUNTIME)(window);
  window.__patchworkDefine.define((_r: unknown, m: { exports: unknown }) => (m.exports = { __esModule: true, default: C }));
  const mod = { exports: {} as any };
  window.__patchworkDefine.factory(null, mod, mod.exports, react);
  expect(typeof mod.exports.default).toBe('function');
  expect(mod.exports.default).not.toBe(C);
  const kit = window.__patchwork.modules['widget'];
  expect(kit.useWidget().width).toBe(500);
  await expect(kit.block.update({ props: { a: 1 } })).rejects.toMatchObject({ code: 'conflict' });
  expect(calls[0]).toEqual(['block', 'update', { props: { a: 1 }, coded: true }]);
});
