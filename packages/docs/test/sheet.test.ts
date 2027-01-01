import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { load, loadAsync, readAsync, snapshot } from '../src/data/index.js';
import * as d from '../src/index.js';
import * as s from '../src/sheet/index.js';
import { fastYaml, writeRoot } from '../src/sheet/write.js';
import { readProps } from '../src/json.js';
import * as c from '../src/sheetcalc/index.js';

const fx = (n: string): string => readFileSync(new URL(`../spec/fixtures/sheets/${n}`, import.meta.url), 'utf8');
const cases = JSON.parse(fx('cases.json'));
const wasm = readFileSync(new URL('../node_modules/@ironcalc/wasm-xlsx/wasm_bg.wasm', import.meta.url));
const P = 'b/budget.sheet.yaml';
const SRC = fx('budget.sheet.yaml');

beforeAll(() => c.initCalc(wasm));

const file = (sheet: unknown, meta: d.Props = {}): string => JSON.stringify({ doc: 1, ...meta, sheet });
const J = 'x.sheet.json';
const of = (text: string, path = J): s.Sheet => s.sheetOf(d.readFile(path, text)!).sheet;
const one = (rows: s.Cell[][], more: Partial<s.Tab> = {}): string => file({ tabs: [{ id: 't', title: 'T', rows, ...more }] });
const rows = (text: string, i = 0): s.Cell[][] => of(text).tabs[i]!.rows ?? [];

describe('sheet fixtures', () => {
  it('reads fragments', () => {
    for (const k of cases.read) {
      const v = s.sheetAdapter.read(d.readFile(J, file(k.sheet))!, k.at);
      expect(v, k.at).toEqual(k.missing ? undefined : k.expect);
    }
  });
  it('calculates', () => {
    for (const k of cases.calc) {
      const got = c.calculate(of(file(k.sheet)));
      expect(s.readComputed(got, k.at), JSON.stringify(k.sheet)).toEqual(k.expect);
      expect(got.problems.length, got.problems.join()).toBe(k.problems ?? 0);
    }
  });
  it('patches', () => {
    const base = file({ names: { pick: 'T!B2' }, tabs: [{ id: 't', title: 'T', rows: [['a', 'b'], [1, 2], [3, 4]] }] });
    for (const k of cases.patch) {
      if (k.error) expect(() => d.patchFile(J, base, k.patch), JSON.stringify(k.patch)).toThrow();
      else expect(rows(d.patchFile(J, base, k.patch))).toEqual(k.expect);
    }
  });
  it('reports invalid content', () => {
    for (const k of cases.invalid) expect(s.sheetAdapter.validate(d.readFile(J, file(k))!).length, JSON.stringify(k)).toBeGreaterThan(0);
  });
  it('formats', () => {
    for (const [v, f, want] of cases.format) expect(s.show(v, f ?? undefined)).toBe(want);
  });
});

describe('sheet files', () => {
  it('round-trips the canonical form', () => {
    const f = d.readFile(P, SRC)!;
    expect(f.known).toBe(true);
    expect(s.sheetAdapter.validate(f)).toEqual([]);
    expect(writeRoot(d.rootOfFile(f), 'yaml')).toBe(SRC);
    expect(writeRoot(d.rootOfFile(f), 'yaml', SRC, d.rootOfFile(f), true)).toBe(SRC);
    const json = writeRoot(d.rootOfFile(f), 'json');
    expect(d.rootOfFile(d.readFile(J, json)!)).toEqual(d.rootOfFile(f));
  });
  it('keeps odd text and unknown keys', () => {
    const odd = ['yes', 'null', '12', 'a: b', '# x', ' lead', 'q"uote\\', 'two\nlines', '\u2028', '$x', 'é', '[a]', '{b}'];
    const sheet = { version: 1, extra: { k: [1] }, tabs: odd.map((t, i) => ({ id: `t${i}`, title: 'T', custom: t, fields: [t], rows: [[t]] })) };
    const back = readProps(writeRoot({ doc: 1, sheet }, 'yaml'));
    expect(back['sheet']).toEqual(sheet);
  });
  it('reads large files quickly', () => {
    const big = Array.from({ length: 3000 }, (_, i) => [`row ${i}`, i, `=B${i + 1}*2`]);
    const text = s.newSheet({ tabs: [{ id: 't', title: 'T', rows: big, widgets: [{ id: 'w', at: { anchor: 'E1', cols: 2, rows: 2 }, block: { name: 'Embed', props: { of: 'w.tsx' } } }] }, { id: 'u', title: 'U', rows: [[1]] }] }, { title: 'Big' });
    expect(fastYaml(text, readProps)).toEqual(readProps(text));
    const next = d.patchFile(P, text, { set: [{ id: 'u!A1', value: 2 }] });
    expect(next).toBe(text.replace('[1]', '[2]'));
    expect(d.setFileMeta(P, text, { id: 'abc' })).toContain('id: abc');
  });
  it('creates, describes, and relinks', () => {
    const made = d.createFile('sheet', 'n.sheet.yaml', 'New');
    expect(made).toContain('title: New');
    expect(of(made, 'n.sheet.yaml').tabs[0]!.id).toBe('sheet1');
    expect(JSON.parse(d.createFile('sheet', J, 'New')).sheet.version).toBe(1);
    const f = d.readFile(P, SRC)!;
    expect(s.sheetAdapter.describe(f).sections.map((x) => x.id)).toEqual(['costs', 'work', 'summary', 'total', 'spend']);
    expect(s.sheetAdapter.blocks(f)[0]).toMatchObject({ id: 'chart', at: 'costs' });
    expect(d.fileRefs(P, SRC).map((r) => r.ref)).toEqual(['tasks.yaml', './chart.tsx']);
    expect(d.relinkFile(P, SRC, (r) => (r.ref === './chart.tsx' ? './c2.tsx' : undefined))).toBe(SRC.replace('./chart.tsx', './c2.tsx'));
    expect(s.sheetAdapter.setProps(f, 'chart', { n: 1 })).toContain('n: 1');
    expect(s.sheetAdapter.plain(f)).toContain('| Ads | marketing | $4,000.00 |');
  });
  it('refuses to edit lossy or newer files', () => {
    expect(() => d.patchFile(J, file({ version: 2, tabs: [] }), { set: [] })).toThrow();
    expect(() => d.patchFile(J, one([[{ x: 1 } as never]]), { set: [{ id: 't!B1', value: 1 }] })).toThrow();
  });
  it('patches tabs, widgets, and names', () => {
    let t = d.patchFile(P, SRC, { set: [{ id: 'costs', title: 'My costs' }] });
    expect(t).toContain("=SUM('My costs'!C:C)");
    expect(of(t, P).names!['spend']).toBe("'My costs'!$A$1:$C$3");
    t = d.patchFile(P, t, { set: [{ id: 'chart', at: { anchor: 'F3' } }, { id: 'more', title: 'More', rows: [[1]] }, { id: 'w2', in: 'more', at: { anchor: 'A3', cols: 2, rows: 2 }, block: { name: 'Embed', props: { of: 'w.tsx' } } }, { id: 'first', ref: 'More!A1' }] });
    let sh = of(t, P);
    expect(sh.tabs[0]!.widgets![0]!.at).toEqual({ anchor: 'F3', cols: 6, rows: 12 });
    expect(sh.tabs[3]!.widgets![0]!.id).toBe('w2');
    expect(sh.names!['first']).toBe('More!$A$1');
    t = d.patchFile(P, t, { remove: ['chart', 'more', 'costs'] });
    sh = of(t, P);
    expect(Object.keys(sh.names!)).toEqual(['total']);
    expect(sh.tabs[1]!.rows![1]![1]).toBe('=SUM(#REF!)');
    expect(() => d.patchFile(P, SRC, { set: [{ id: 'work!A1', value: 1 }] })).toThrow();
    expect(() => d.patchFile(P, SRC, { set: [{ id: 'tasks', title: 'X' }] })).toThrow();
  });
});

describe('merging and review', () => {
  const base = one([['a', 'b'], [1, 2], [3, 4], [5, 6]]);
  const merge = (m: string, t: string) => d.merge(base, m, t, { path: J });
  it('merges cells and keeps both appends', () => {
    const r = merge(one([['a', 'b'], [9, 2], [3, 4], [5, 6], [7, 7]]), one([['a', 'b'], [1, 2], [3, 8], [5, 6], [8, 8]]));
    expect(r.conflicts).toEqual([]);
    expect(rows(r.text)).toEqual([['a', 'b'], [9, 2], [3, 8], [5, 6], [8, 8], [7, 7]]);
  });
  it('settles cell conflicts, even on cleared cells', () => {
    const r = merge(one([['a', 'b'], [1, 2], [3, 4], [5]]), one([['a', 'b'], [1, 2], [3, 4], [5, 60]]));
    expect(r.conflicts.map((k) => k.key)).toEqual(['/sheet/tabs/0/rows/3/1']);
    expect(rows(d.settle(r, 'theirs', { path: J }))[3]).toEqual([5, 60]);
  });
  it('conflicts on a reshaped tab', () => {
    const r = merge(one([['a', 'b'], ['new', 0], [1, 2], [3, 4], [5, 6]]), one([['a', 'b'], [1, 2], [3, 8], [5, 6]]));
    expect(r.conflicts.map((k) => k.key)).toEqual(['/sheet/tabs/0']);
  });
  it('merges separate tabs and shared keys', () => {
    const m = d.patchFile(P, SRC, { set: [{ id: 'costs!C2', value: 1 }] });
    const t = d.setFileMeta(P, d.patchFile(P, SRC, { set: [{ id: 'summary!A2', value: 'Sum' }] }), { title: 'B2' });
    const r = d.merge(SRC, m, t, { path: P });
    expect(r.conflicts).toEqual([]);
    expect(r.text).toContain('title: B2');
    expect(of(r.text, P).tabs[0]!.rows![1]![2]).toBe(1);
    expect(of(r.text, P).tabs[2]!.rows![1]![0]).toBe('Sum');
  });
  it('describes and undoes changes', () => {
    const after = one([['a', 'b'], [1, 20], [3, 4], [5, 6], [7, 8]], { title: 'U' });
    const { hunks } = d.diff(base, after, { path: J });
    expect(hunks.map((h) => h.label)).toEqual(['Changed the name of U', 'Changed b of 1 in U', 'Added a row to U']);
    expect(rows(d.undoHunks(base, after, [hunks[1]!.id], { path: J }))[1]).toEqual([1, 2]);
    expect(d.diff(base, one([['a', 'b'], [3, 4], [5, 6]]), { path: J }).hunks[0]!.label).toMatch(/Removed a row/u);
  });
});

describe('engine', () => {
  const book: s.Sheet = {
    names: { mid: 'T!$A$2' },
    tabs: [
      { id: 't', title: 'T', rows: [[1], [2], [3], ['=sum( A1:A3 )']], styles: [{ at: 'A2:A3', bold: true }] },
      { id: 'u', title: 'U', rows: [['=T!A2', '=1+1']] },
    ],
  };
  it('rewrites references when reshaping', () => {
    const ins = c.reshapeSheet(book, 't', { axis: 'row', at: 1, n: 1 });
    expect(ins.tabs[0]!.rows![4]).toEqual(['=SUM(A1:A4)']);
    expect(ins.tabs[1]!.rows![0]).toEqual(['=T!A3', '=1+1']);
    expect(ins.names!['mid']).toBe('T!$A$3');
    expect(ins.tabs[0]!.styles![0]!.at).toBe('A3:A4');
    const del = c.reshapeSheet(book, 't', { axis: 'row', at: 1, n: -1 });
    expect(del.tabs[0]!.rows![2]).toEqual(['=SUM(A1:A2)']);
    expect(del.tabs[1]!.rows![0]![0]).toContain('#REF!');
    expect(del.names).toBeUndefined();
    expect(s.reshape(book, 't', { axis: 'row', at: 1, n: 1 }).tabs[0]!.rows![4]).toEqual(['=sum( A1:A4 )']);
    expect(s.shiftFormula('=A1+$B$2+C$3', 1, 1)).toBe('=B2+$B$2+D$3');
  });
  it('recalculates edits in a session', () => {
    const ses = new c.Session();
    let b: s.Sheet = { tabs: [{ id: 't', title: 'T', rows: [[1, 2]] }] };
    ses.run(b);
    b = s.putCells(b, 't', [[0, 2, '=A1/4'], [0, 3, '=DATE(2026,1,1)']]);
    const g = ses.run(b).grids[0] as c.Shown;
    expect(g.values[0]).toEqual([1, 2, 0.25, 46023]);
    expect(g.formats?.['D1']).toBeTruthy();
    b = s.putCells(b, 't', [[0, 0, 8], [0, 1, null]]);
    expect(ses.run(b).grids[0]!.values[0]).toEqual([8, null, 2, 46023]);
    ses.close();
  });
  it('feeds data', async () => {
    const tree = snapshot({ [P]: SRC, 'b/tasks.yaml': '- { title: A, status: open }\n- { title: B, status: done }\n' });
    const ev = { evaluators: { sheet: async (j: d.Job) => s.evaluationOf(c.calculate(of(j.source, j.path), j.inputs)) } };
    const r = await readAsync(P, 'summary', tree, ev);
    expect(r.value).toEqual([{ metric: 'Total', value: 6500 }, { metric: 'Open', value: 1 }, { metric: 'Broken', value: null }]);
    expect(r.problems.join()).toContain('#DIV/0!');
    const doc = '---\ndata:\n  t: budget.sheet.yaml#total\n---\n';
    expect((await loadAsync(doc, 'b/d.md', tree, {}, ev)).values['t']).toBe(6500);
    expect(load(doc, 'b/d.md', tree).problems[0]!.message).toContain("can't be calculated");
    expect((await loadAsync(SRC, P, tree, {}, ev)).derived['total']).toBe(6500);
  });
  it('reads back the output of its own widget', async () => {
    const w = "export const widget = { inputs: { n: { type: 'number' } }, outputs: { twice: { type: 'number' } } };\nexport function compute() {}\n";
    const seen: unknown[] = [];
    const ev = {
      outputs: true,
      evaluators: {
        sheet: async (j: d.Job) => s.evaluationOf(c.calculate(of(j.source, j.path), j.inputs)),
        widget: async (j: d.Job) => (seen.push(j.inputs['n']), { values: { twice: Number(j.inputs['n']) * 2 }, read: () => null, problems: [] }),
      },
    };
    const text = file(
      { names: { sum: 'T!$A$2' }, tabs: [
        { id: 't', title: 'T', rows: [['a'], ['=2+3']], widgets: [{ id: 'm', at: { anchor: 'C1', cols: 2, rows: 2 }, block: { name: 'Embed', props: { of: 'w.tsx', n: '$sum' } } }] },
        { id: 'back', title: 'Back', from: '$out' },
      ] },
      { data: { out: '#m.twice' } },
    );
    const tree = snapshot({ [J]: text, 'w.tsx': w });
    const r = await loadAsync(text, J, tree, {}, ev);
    expect(r.problems).toEqual([]);
    expect(r.values['out']).toBe(10);
    expect(r.derived['back']).toEqual([{ value: 10 }]);
    expect(seen).toEqual([5]);
    expect((await readAsync(J, 'back!A2', tree, ev)).value).toBe(10);
    expect(load(text, J, tree).problems[0]!.message).toContain("can't be computed here");
  });
  it('caps wasm memory', () => {
    const capped = c.capMemory(wasm, 64);
    expect(capped.length).toBeGreaterThan(wasm.length - 2);
    expect(() => c.capMemory(new Uint8Array(20), 64)).toThrow();
  });
});

describe('worker client', () => {
  const inline = (hang = false) => {
    let spawned = 0;
    const client = c.calcClient({
      timeout: 300,
      wasm: async () => wasm,
      spawn() {
        spawned++;
        let on: (m: unknown) => void = () => undefined;
        const serve = c.serveCalc((a) => queueMicrotask(() => on(a)));
        return { post: (m) => (hang && (m as c.Ask).op !== 'init' ? undefined : serve(m as c.Ask)), listen: (f) => void (on = f), stop: () => undefined };
      },
    });
    return { client, spawned: () => spawned };
  };
  it('evaluates through a worker', async () => {
    const { client } = inline();
    const e = await c.evaluatorFor(client)({ key: 'k', kind: 'sheet', path: P, source: SRC, inputs: {} });
    expect(e.read('total')).toBe(6500);
    await expect(client.readXlsx(new Uint8Array(40))).rejects.toThrow(/xlsx/u);
  });
  it('replaces a worker that hangs', async () => {
    const { client, spawned } = inline(true);
    const e = await c.evaluatorFor(client)({ key: 'k', kind: 'sheet', path: P, source: SRC, inputs: {} });
    expect(e.read('total')).toBe(null);
    expect(e.problems[0]).toContain('longer than');
    await expect(client.calc({ tabs: [] })).rejects.toThrow();
    expect(spawned()).toBe(2);
  });
});

describe('conversion', () => {
  it('reads and writes CSV', () => {
    const r = c.readCsv('name,n,code\r\n"Smith, J","1,200",007\r\n=1+1,5%,\r\n');
    expect(r.rows).toEqual([['name', 'n', 'code'], ['Smith, J', 1200, '007'], ["'=1+1", 0.05]]);
    expect(r.notes).toHaveLength(1);
    expect(c.writeCsv({ id: 't', title: 'T', header: true, values: [['a,b', -2, '=x']] })).toBe('"a,b",-2,\'=x\r\n');
  });
  it('round-trips xlsx', () => {
    const sheet: s.Sheet = {
      names: { total: "'My tab'!$B$4" },
      tabs: [
        {
          id: 'my_tab',
          title: 'My tab',
          freeze: { rows: 1 },
          columns: { A: { width: 200 }, B: { format: 'usd' }, C: { type: 'date' } },
          styles: [{ at: 'A1:C1', bold: true, fill: '#eeeeee' }],
          rows: [['item', 'cost', 'when'], ['007', 10.5, '2026-12-31'], ["'=text", 4, '2027-01-01'], ['Total', '=SUM(B2:B3)']],
          widgets: [{ id: 'w', at: { anchor: 'E1', cols: 2, rows: 2 }, block: { name: 'Embed', props: {} } }],
        },
        { id: 'two', title: 'Two', rows: [['=total*2', true]] },
      ],
    };
    const out = c.writeXlsx(sheet);
    expect(out.notes).toEqual(['Left out: 1 widget']);
    const back = c.readXlsx(out.bytes);
    const t = back.sheet.tabs[0]!;
    expect(back.sheet.names).toEqual(sheet.names);
    expect(t.rows).toEqual(sheet.tabs[0]!.rows);
    expect(t.freeze).toEqual({ rows: 1 });
    expect(t.columns!['B']).toEqual({ format: 'usd' });
    expect(t.columns!['C']).toEqual({ type: 'date' });
    expect(t.columns!['A']!.width).toBeCloseTo(200, -1);
    expect(t.styles).toEqual([{ at: 'A1:C1', bold: true, fill: '#eeeeee' }]);
    expect(back.sheet.tabs[1]!.rows).toEqual(sheet.tabs[1]!.rows);
    expect(s.readSheet(back.sheet as never).problems).toEqual([]);
  });
});

describe('editing', () => {
  it('reads typed text', () => {
    expect(['12', '$1,200.50', '5%', '007', 'true', "'12", '=A1', 'hi', ''].map((x) => s.typed(x))).toEqual([12, 1200.5, 0.05, '007', true, "'12", '=A1', 'hi', null]);
    expect(s.editable('12')).toBe("'12");
  });
  it('restyles ranges', () => {
    let t: s.Tab = { id: 't', title: 'T' };
    t = s.restyle(t, s.parseRange('A1:C3')!, { bold: true });
    t = s.restyle(t, s.parseRange('B2')!, { bold: undefined });
    const st = s.styler(t);
    expect([st.at(0, 0).bold, st.at(1, 1).bold, st.at(2, 2).bold]).toEqual([true, undefined, true]);
    t = s.restyle(t, s.parseRange('B:B')!, { format: 'usd' });
    expect(t.columns).toEqual({ B: { format: 'usd' } });
  });
});
