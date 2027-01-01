// What `data` reads from a workbook.
import { isProps, own, put, type Json, type Props } from '../json.js';
import { isFileRecord } from '../sources.js';
import type { Evaluation } from '../typed/types.js';
import { bindingOf, lookup, toText } from '../values.js';
import { isFormula, literal, SHEET_LIMITS, widthOf, type Cell, type Sheet, type Tab } from './model.js';
import { colName, MAX_COL, MAX_ROW, parseRange, parseTarget, sameTab, type Range } from './refs.js';

/** Computed cells of one tab. */
export interface Grid {
  id: string;
  title: string;
  header: boolean;
  /** Raw values. Errors are null. */
  values: Cell[][];
  /** Error codes by address. */
  errors?: Record<string, string>;
}

/** Everything computed for a workbook, in a form that can be posted. */
export interface Computed {
  grids: Grid[];
  names: Record<string, string>;
  problems: string[];
}

const scalar = (v: Json | undefined): Cell =>
  v === undefined || v === null || v === ''
    ? null
    : Array.isArray(v)
      ? v.every((x) => x === null || typeof x !== 'object')
        ? v.map(toText).join(', ') || null
        : JSON.stringify(v)
      : typeof v === 'object'
        ? JSON.stringify(v)
        : v;

const field = (item: Json, f: string): Json | undefined =>
  isProps(item) ? (Object.hasOwn(item, f) ? item[f] : lookup(item, f)) : f === 'value' ? item : undefined;

/** The cells a `from` tab shows. */
export function sourceGrid(t: Tab, inputs: Props): Cell[][] {
  const p = bindingOf(t.from);
  let v = p ? lookup(inputs, p) : undefined;
  if (isProps(v))
    v = Object.entries(v).map(([key, x]): Json => (isProps(x) ? { key, ...x } : { key, value: x }));
  else if (v !== undefined && v !== null && !Array.isArray(v)) v = [v];
  const items = ((v ?? []) as Json[]).slice(0, SHEET_LIMITS.rows);
  if (!t.fields && items.length && items.every(Array.isArray))
    return (items as Json[][]).map((r) => r.slice(0, SHEET_LIMITS.width).map(scalar));
  let fields = t.fields;
  if (!fields) {
    const first = items.find(isProps);
    if (!first) fields = items.length ? ['value'] : [];
    else if (isFileRecord(first)) fields = ['title', 'summary', 'tags'];
    else {
      const seen = new Set<string>();
      for (const i of items.slice(0, 200)) if (isProps(i)) for (const k of Object.keys(i)) seen.add(k);
      fields = [...seen];
    }
  }
  const cols = fields.slice(0, SHEET_LIMITS.width);
  if (!cols.length) return [];
  const body = items.map((i) => cols.map((f) => scalar(field(i, f))));
  return t.header === false ? body : [cols, ...body];
}

export const needsCalc = (s: Sheet): boolean =>
  s.tabs.some((t) => t.from !== undefined || (t.rows ?? []).some((r) => r.some(isFormula)));

/** Values without an engine: formulas read as null. */
export function direct(s: Sheet, inputs: Props = {}): Computed {
  return {
    grids: s.tabs.map((t) => ({
      id: t.id,
      title: t.title,
      header: t.header !== false,
      values: t.from !== undefined ? sourceGrid(t, inputs) : (t.rows ?? []).map((r) => r.map((v) => (isFormula(v) ? null : literal(v)))),
    })),
    names: s.names ?? {},
    problems: [],
  };
}

export function headers(row: readonly Cell[] | undefined, c0: number, width: number): string[] {
  const seen = new Set<string>();
  return Array.from({ length: width }, (_, i) => {
    const base = toText(row?.[c0 + i] ?? null).trim() || colName(c0 + i);
    let k = base;
    for (let n = 2; seen.has(k); n++) k = `${base}_${n}`;
    seen.add(k);
    return k;
  });
}

export interface Place {
  grid: Grid;
  range: Range;
  /** A single cell. */
  one: boolean;
}

const find = <T>(all: T[], name: string, of: (x: T) => string): T | undefined =>
  all.find((x) => of(x) === name) ?? all.find((x) => sameTab(of(x), name));

const whole = (g: Grid): Range => ({ r0: 0, c0: 0, r1: g.values.length - 1, c1: widthOf(g.values) - 1 });

/** Clips open-ended ranges to the used cells. */
function clip(g: Grid, r: Range): Range {
  const w = whole(g);
  return {
    ...r,
    r1: r.r1 === MAX_ROW - 1 || r.r1 - r.r0 >= SHEET_LIMITS.rows ? Math.max(r.r0, Math.min(w.r1, r.r0 + SHEET_LIMITS.rows)) : r.r1,
    c1: r.c1 === MAX_COL - 1 || r.c1 - r.c0 >= SHEET_LIMITS.width ? Math.max(r.c0, w.c1) : r.c1,
  };
}

/** The cells a fragment names. */
export function placeOf(c: Computed, fragment: string): Place | undefined {
  const bang = fragment.indexOf('!');
  if (bang >= 0) {
    const grid = find(c.grids, fragment.slice(0, bang), (g) => g.id);
    const text = fragment.slice(bang + 1);
    const range = parseRange(text);
    return grid && range ? { grid, range: clip(grid, range), one: !text.includes(':') } : undefined;
  }
  const grid = find(c.grids, fragment, (g) => g.id);
  if (grid) return { grid, range: whole(grid), one: false };
  const name = find(Object.keys(c.names), fragment, (n) => n);
  const text = name === undefined ? undefined : own(c.names, name);
  const to = text === undefined ? undefined : parseTarget(text);
  const at = to?.tab === undefined ? undefined : c.grids.find((g) => sameTab(g.title, to.tab!));
  return at && to ? { grid: at, range: clip(at, to.range), one: !text!.includes(':') } : undefined;
}

export function valueAt(p: Place): Json {
  const { grid, range: g } = p;
  const at = (r: number, c: number): Cell => grid.values[r]?.[c] ?? null;
  if (p.one) return at(g.r0, g.c0);
  const width = g.c1 - g.c0 + 1;
  const last = Math.min(g.r1, g.r0 + SHEET_LIMITS.rows - (grid.header ? 0 : 1));
  if (width <= 0 || last < g.r0) return [];
  if (!grid.header) {
    const out: Json[] = [];
    for (let r = g.r0; r <= last; r++) out.push(Array.from({ length: width }, (_, i) => at(r, g.c0 + i)));
    return out;
  }
  const keys = headers(grid.values[g.r0], g.c0, width);
  const out: Json[] = [];
  for (let r = g.r0 + 1; r <= last; r++) {
    const rec: Props = {};
    keys.forEach((k, i) => put(rec, k, at(r, g.c0 + i)));
    out.push(rec);
  }
  return out;
}

export function readComputed(c: Computed, fragment: string): Json | undefined {
  if (!fragment) {
    const out: Props = {};
    for (const g of c.grids) put(out, g.id, valueAt({ grid: g, range: whole(g), one: false }));
    return out;
  }
  const p = placeOf(c, fragment);
  return p && valueAt(p);
}

/** The scope a workbook adds: each tab and each name. */
export function scopeOf(c: Computed): Props {
  const out: Props = {};
  for (const n of [...c.grids.map((g) => g.id), ...Object.keys(c.names)]) {
    const v = readComputed(c, n);
    if (v !== undefined) put(out, n, v);
  }
  return out;
}

const behind = new WeakMap<Evaluation, Computed>();

export function evaluationOf(c: Computed): Evaluation {
  const e: Evaluation = { values: scopeOf(c), read: (f) => readComputed(c, f), problems: c.problems };
  behind.set(e, c);
  return e;
}

/** The computed cells behind an evaluation made here. */
export const computedBy = (e: Evaluation): Computed | undefined => behind.get(e);

export function errorNote(g: Grid): string | undefined {
  const all = Object.entries(g.errors ?? {});
  if (!all.length) return undefined;
  const [at, code] = all[0]!;
  return all.length === 1 ? `${g.title}!${at} is ${code}` : `${g.title} has ${all.length} errors, such as ${code} at ${at}`;
}

// ---- Dates ----

const EPOCH = Date.UTC(1899, 11, 30);
const DAY = 86_400_000;

/** An ISO date or date-time as a spreadsheet serial number. */
export function serialOf(s: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/u.exec(s.trim());
  if (!m) return undefined;
  const [y, mo, d, h, mi, se] = m.slice(1).map((x) => Number(x ?? 0)) as [number, number, number, number, number, number];
  const t = Date.UTC(y, mo - 1, d, h, mi, se);
  const back = new Date(t);
  if (back.getUTCMonth() !== mo - 1 || back.getUTCDate() !== d || h > 23 || mi > 59 || se > 59 || y < 1900) return undefined;
  return (t - EPOCH) / DAY;
}

export function isoOf(n: number): string | undefined {
  if (!Number.isFinite(n) || n < 61 || n > 2_958_465) return undefined;
  const s = new Date(EPOCH + Math.round(n * 86_400) * 1000).toISOString();
  return s.endsWith('T00:00:00.000Z') ? s.slice(0, 10) : s.slice(0, 19);
}
