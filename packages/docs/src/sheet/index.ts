// The sheet model: reading, writing, patching, merging, and reviewing
// workbooks without a formula engine.
import { wholeFile, type Conflict } from '../conflict.js';
import { select } from '../data/read.js';
import { nameOf } from '../files.js';
import { DocError, equal, isProps, own, readProps, type Json, type Props } from '../json.js';
import { strings } from '../outline.js';
import type { Block } from '../parse.js';
import { plainTable } from '../plain.js';
import { asBlock, declared, mergedOf, plainValue } from '../typed/declared.js';
import { copy, fail, problem, quickYaml, rootOfFile, writable } from '../typed/model.js';
import { encodingOf, typedStem, type Encoding } from '../typed/names.js';
import type { Evaluation, TypeAdapter, TypeDef, TypedFile } from '../typed/types.js';
import { toText } from '../values.js';
import { withTab } from './edit.js';
import { show, styler } from './format.js';
import { diffSheets, mergeSheets } from './merge.js';
import { isFormula, literal, readSheet, SHEET_LIMITS, widthOf, type Cell, type Read, type Sheet, type Tab } from './model.js';
import { patchSheet } from './patch.js';
import { addr, colName, type Range } from './refs.js';
import { computedBy, direct, headers, needsCalc, placeOf, readComputed, valueAt, type Computed, type Grid } from './values.js';
import { fastYaml, writeRoot } from './write.js';

export * from './refs.js';
export * from './model.js';
export * from './values.js';
export * from './format.js';
export * from './edit.js';
export { checked as checkSheet, patchSheet } from './patch.js';

quickYaml((t) => fastYaml(t, readProps));

const P = (v: unknown): Props => v as Props;
const reads = new WeakMap<TypedFile, Read>();

/** The workbook a file holds. Shared, so don't change it in place. */
export function sheetOf(f: TypedFile): Read {
  let r = reads.get(f);
  if (!r) reads.set(f, (r = readSheet(f.content, f.meta)));
  return r;
}

/** Whether a file's cells may be edited here. */
export const canEdit = (f: TypedFile): boolean => !f.readOnly && !sheetOf(f).lossy;

function editableSheet(f: TypedFile): Sheet {
  writable(f);
  const r = sheetOf(f);
  if (r.lossy) throw new DocError('read-only', `Fix this in the source first: ${r.problems[0] ?? 'the sheet is unreadable'}`);
  return r.sheet;
}

const write = (f: TypedFile, root: Props): string => writeRoot(root, f.encoding, f.source, rootOfFile(f));

/** The source of `f` holding `s`. */
export function writeSheet(f: TypedFile, s: Sheet): string {
  writable(f);
  if (equal(P(s), f.content)) return f.source;
  const out = write(f, { ...f.meta, sheet: P(s) });
  if (out.length > SHEET_LIMITS.bytes && out.length > f.source.length) fail('A workbook holds at most 1 MB');
  return out;
}

/** The source of a new workbook file. */
export const newSheet = (s: Sheet, meta: Props = {}, enc: Encoding = 'yaml'): string =>
  writeRoot({ doc: 1, ...meta, sheet: P({ version: 1, ...s }) }, enc);

const template: Sheet = { tabs: [{ id: 'sheet1', title: 'Sheet1', freeze: { rows: 1 }, rows: [] }] };

const def: TypeDef = {
  name: 'sheet',
  label: 'Sheet',
  description: 'A workbook of tabs with cells and formulas',
  version: 1,
  encoding: 'yaml',
  template: P(template),
  schema: {
    type: 'object',
    properties: {
      version: { type: 'number' },
      names: { type: 'object', additionalProperties: { type: 'string' } },
      tabs: {
        type: 'array',
        key: 'id',
        items: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            title: { type: 'string' },
            widgets: {
              type: 'array',
              key: 'id',
              items: { type: 'object', properties: { id: { type: 'string' }, at: { type: 'object' }, block: { format: 'block' } } },
            },
          },
        },
      },
    },
  },
};

const base = declared(def, { write });
/** The same adapter over shared keys alone, for merging and comparing them. */
const bare = declared(def, { write: (_f, root) => JSON.stringify(root) });
const onlyMeta = (f: TypedFile): TypedFile => ({ ...f, content: {}, source: JSON.stringify({ ...f.meta, sheet: {} }) });
const metaFrom = (text: string): Props => {
  const { sheet: _, ...meta } = JSON.parse(text) as Props;
  return meta;
};

/** The file without its cells, which hold no references. */
function light(f: TypedFile): TypedFile {
  const tabs = own(f.content, 'tabs');
  if (!Array.isArray(tabs)) return f;
  return { ...f, content: { ...f.content, tabs: tabs.map((t) => (isProps(t) ? (({ rows: _, ...rest }) => rest)(t) : t)) } };
}

const text = (v: Json | undefined): string => (typeof v === 'string' ? v.trim() : '');
const titleOf = (f: TypedFile): string => text(own(f.meta, 'title')) || nameOf(typedStem(f.path));

const directs = new WeakMap<TypedFile, Computed>();
function directOf(f: TypedFile): Computed {
  let c = directs.get(f);
  if (!c) directs.set(f, (c = direct(sheetOf(f).sheet)));
  return c;
}

const MAX_PLAIN = 500;

function table(t: Tab | undefined, g: Grid, r: Range, computed: boolean): string {
  const st = t && styler(t);
  const cell = (i: number, j: number): string => {
    const err = g.errors?.[addr(i, j)];
    if (err) return err;
    const raw = t?.rows?.[i]?.[j];
    if (!computed && isFormula(raw)) return raw;
    return show(g.values[i]?.[j] ?? null, st?.at(i, j).format);
  };
  const width = r.c1 - r.c0 + 1;
  if (width <= 0 || r.r1 < r.r0) return '';
  const cols = Array.from({ length: width }, (_, k) => r.c0 + k);
  const head = g.header ? headers(cols.map((c) => cell(r.r0, c) || null), 0, width).map((h, k) => (cell(r.r0, cols[k]!) ? h : colName(cols[k]!))) : cols.map(colName);
  const from = g.header ? r.r0 + 1 : r.r0;
  const rows: Json[][] = [];
  for (let i = from; i <= Math.min(r.r1, from + MAX_PLAIN - 1); i++) rows.push(cols.map((c) => cell(i, c)));
  const more = r.r1 - from + 1 - MAX_PLAIN;
  const body = rows.length ? plainTable(head, rows) : head.join(', ');
  return more > 0 ? `${body}\n\n…and ${more} more rows` : body;
}

function plain(f: TypedFile, fragment = '', e?: Evaluation): string {
  const s = sheetOf(f).sheet;
  const c = (e && computedBy(e)) ?? (e ? undefined : directOf(f));
  if (!c) {
    const body = plainValue(e!.read(fragment));
    const all = [fragment ? '' : `# ${titleOf(f)}`, body].filter(Boolean).join('\n\n');
    return all ? `${all}\n` : '';
  }
  const tab = (g: Grid): Tab | undefined => s.tabs.find((t) => t.id === g.id);
  if (fragment) {
    if (fragment.startsWith('/')) return plainValue(select(f.content, fragment));
    const p = placeOf(c, fragment);
    if (!p) return '';
    if (p.one) return toText(valueAt(p));
    const body = table(tab(p.grid), p.grid, p.range, Boolean(e));
    return body ? `${body}\n` : '';
  }
  const parts = [`# ${titleOf(f)}`, text(own(f.meta, 'summary'))];
  for (const g of c.grids) {
    const t = tab(g);
    const body = table(t, g, { r0: 0, c0: 0, r1: g.values.length - 1, c1: widthOf(g.values) - 1 }, Boolean(e));
    const notes = (t?.widgets ?? []).map((w) => w.block.body ?? w.block.label ?? (typeof w.block.props['title'] === 'string' ? w.block.props['title'] : ''));
    if (c.grids.length > 1) parts.push(`## ${g.title}`);
    parts.push(body || (t?.from ? `Shows ${t.from}` : ''), ...notes);
  }
  return `${parts.filter(Boolean).join('\n\n')}\n`;
}

function summary(s: Sheet): string {
  const t = s.tabs[0];
  if (!t) return '';
  const head = t.header === false ? [] : (t.rows?.[0] ?? []).filter((v): v is string => typeof v === 'string' && !isFormula(v)).map((v) => String(literal(v as Cell)));
  const lead = s.tabs.length > 1 ? `Tabs: ${s.tabs.map((x) => x.title).join(', ')}` : head.join(', ');
  return lead.slice(0, 200);
}

export const sheetAdapter: TypeAdapter = {
  ...base,
  describe(f) {
    const s = sheetOf(f).sheet;
    const id = text(own(f.meta, 'id'));
    return {
      ...(id ? { id } : {}),
      title: text(own(f.meta, 'title')),
      summary: text(own(f.meta, 'summary')).replace(/\s+/gu, ' ').slice(0, 200) || summary(s),
      tags: strings(own(f.meta, 'tags')),
      sections: [
        ...s.tabs.map((t) => ({ id: t.id, title: t.title, depth: 2 })),
        ...Object.keys(s.names ?? {}).map((n) => ({ id: n, title: n, depth: 2 })),
      ],
    };
  },
  validate(f) {
    const out = [...f.problems, ...sheetOf(f).problems.map((m) => problem('props', m))];
    if (f.source.length > SHEET_LIMITS.bytes) out.unshift(problem('props', 'A workbook holds at most 1 MB'));
    return out;
  },
  refs: (f) => base.refs(light(f)),
  relink(f, to) {
    if (f.readOnly) return f.source;
    let root: Props | undefined;
    const l = light(f);
    declared(def, { write: (_f, r) => ((root = r), '') }).relink(l, to);
    if (!root) return f.source;
    const was = own(f.content, 'tabs');
    const now = own(root['sheet'] as Props, 'tabs');
    if (Array.isArray(was) && Array.isArray(now))
      (root['sheet'] as Props)['tabs'] = now.map((t, i) => {
        const o = was[i];
        return isProps(t) && isProps(o) && Object.hasOwn(o, 'rows') ? { ...o, ...t } : t;
      });
    return write(f, root);
  },
  blocks: (f) => sheetOf(f).sheet.tabs.flatMap((t) => (t.widgets ?? []).map((w) => ({ id: w.id, block: asBlock(w.block as unknown as Json)!, at: t.id }))),
  setProps(f, id, props) {
    const s = editableSheet(f);
    const t = s.tabs.find((x) => x.widgets?.some((w) => w.id === id));
    if (!t) throw new DocError('not-found', `There is no block ${id}`);
    return writeSheet(f, withTab(s, t.id, (x) => ({ ...x, widgets: x.widgets!.map((w) => (w.id === id ? { ...w, block: { ...w.block, props: { ...w.block.props, ...props } } as Block } : w)) })));
  },
  patch(f, p) {
    const s = editableSheet(f);
    const next = patchSheet(s, p, f.meta);
    return equal(P(next), P(s)) ? f.source : writeSheet(f, next);
  },
  merge(b, m, t) {
    if ([b, m, t].some((f) => sheetOf(f).lossy)) return wholeFile(b.source, m.source, t.source);
    const top = bare.merge(onlyMeta(b), onlyMeta(m), onlyMeta(t));
    const out: Conflict[] = [...top.conflicts];
    const s = mergeSheets(sheetOf(b).sheet, sheetOf(m).sheet, sheetOf(t).sheet, out);
    if (readSheet(P(s), metaFrom(top.text)).lossy) return wholeFile(b.source, m.source, t.source);
    const keep = out.some((c) => c.key?.includes('/rows/') && c.mine === 'null');
    return mergedOf(writeRoot({ ...metaFrom(top.text), sheet: P(s) }, m.encoding, m.source, rootOfFile(m), keep), out);
  },
  diff(a, b) {
    if (sheetOf(a).lossy || sheetOf(b).lossy) return base.diff(a, b);
    const top = bare.diff(onlyMeta(a), onlyMeta(b));
    const changes = diffSheets(sheetOf(a).sheet, sheetOf(b).sheet, titleOf(b));
    return {
      drafts: [...top.drafts, ...changes.map((c) => c.d)],
      undo(chosen) {
        const s = copy(P(sheetOf(b).sheet) as Json) as unknown as Sheet;
        for (const c of changes) if (chosen.has(c.d)) c.undo(s);
        return write(b, { ...metaFrom(top.undo(chosen)), sheet: P(s) });
      },
    };
  },
  read(f, fragment, e) {
    if (fragment.startsWith('/')) return select(f.content, fragment);
    return e ? e.read(fragment) : readComputed(directOf(f), fragment);
  },
  evaluates: (f) => needsCalc(sheetOf(f).sheet),
  derives(f) {
    const s = sheetOf(f).sheet;
    return [...s.tabs.map((t) => t.id), ...Object.keys(s.names ?? {})];
  },
  plain,
  create: (path, title) => newSheet(template, { title }, encodingOf(path) ?? 'yaml'),
  write,
};
