// Calculates workbooks with IronCalc.
import { getTokens, Model } from '@ironcalc/wasm-xlsx';
import { DocError, type Props } from '../json.js';
import { reshape } from '../sheet/edit.js';
import { isDateCode } from '../sheet/format.js';
import { isFormula, literal, SHEET_LIMITS, trim, widthOf, type Cell, type Sheet, type Tab } from '../sheet/model.js';
import { addr, colIndex, formulaProblem, moved, parseTarget, reshapeFormula, sameTab, targetText, type Reshape } from '../sheet/refs.js';
import { errorNote, isoOf, serialOf, sourceGrid, type Computed, type Grid } from '../sheet/values.js';
import { isBroken, ready, survive } from './wasm.js';

/** Shows numbers with 15 significant digits. `E+00` mangles long exponents. */
export const RAW = '0.00000000000000E+0';
const RAW_TEXT = /^-?\d\.\d{14}E[+-]\d+$/u;

export const area = (sheet: number, r: number, c: number, height = 1, width = 1) => ({ sheet, row: r + 1, column: c + 1, width, height });

export const newModel = (): Model => {
  ready();
  return new Model('book', 'en', 'UTC', 'en');
};

export function free(m: Model | undefined): void {
  if (m && !isBroken())
    try {
      m.free();
    } catch {
      // Already gone.
    }
}

/** Runs `f`, turning engine traps into `CalcCrash`. */
export function guard<T>(f: () => T): T {
  ready();
  try {
    return f();
  } catch (e) {
    survive(e);
    throw e instanceof DocError ? e : new DocError('invalid', String(e instanceof Error ? e.message : e));
  }
}

export function attempt(f: () => void): boolean {
  try {
    f();
    return true;
  } catch (e) {
    survive(e);
    return false;
  }
}

export function dateColumns(t: Tab): Set<number> {
  const out = new Set<number>();
  for (const [k, v] of Object.entries(t.columns ?? {})) {
    const c = colIndex(k);
    if (c !== undefined && v.type === 'date') out.add(c);
  }
  return out;
}

/** Why the engine won't take a formula. */
export function unusable(f: string): string | undefined {
  const why = formulaProblem(f);
  if (why) return why;
  if (f.length > 1000) {
    let n = 0;
    attempt(() => (n = getTokens(f).length));
    if (n > 1000) return 'is too complex';
  }
  return undefined;
}

/** The input that stores a cell in the engine. */
export function inputOf(v: Cell, date: boolean, source = false): string {
  if (v === null || v === '') return '';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (!source && isFormula(v)) return unusable(v) ? '=1+' : v;
  const s = source ? v : (literal(v) as string);
  if (s === '') return '';
  if (date) {
    const n = serialOf(s);
    if (n !== undefined) return String(n);
  }
  return `'${s}`;
}

/** A raw value, or an error code. */
export function readCell(m: Model, s: number, r: number, c: number): { v: Cell; err?: string; fmt?: string } {
  const type = m.getCellType(s, r + 1, c + 1);
  let text = m.getFormattedCellValue(s, r + 1, c + 1);
  if (type === 16) return { v: null, err: text || '#ERROR!' };
  if (type === 2) return { v: text === '' ? null : text };
  if (type === 4) return { v: text.toUpperCase() === 'TRUE' };
  if (text === '') return { v: null };
  let fmt: string | undefined;
  if (!RAW_TEXT.test(text)) {
    fmt = m.getCellStyle(s, r + 1, c + 1).style.num_fmt;
    m.updateRangeStyle(area(s, r, c), 'num_fmt', RAW);
    text = m.getFormattedCellValue(s, r + 1, c + 1);
  }
  const n = Number(text);
  return { v: Number.isFinite(n) ? n : null, ...(fmt ? { fmt } : {}) };
}

/** A value spilled from another cell. Its content is exact. */
export function readSpilled(m: Model, s: number, r: number, c: number): { v: Cell; err?: string; fmt?: string } {
  if (m.getCellType(s, r + 1, c + 1) !== 1) return readCell(m, s, r, c);
  const text = m.getCellContent(s, r + 1, c + 1);
  if (text === '') return { v: null };
  const n = Number(text);
  return Number.isFinite(n) ? { v: n } : readCell(m, s, r, c);
}

/** Gives formula cells the raw format, in vertical runs. */
export function expose(m: Model, s: number, cells: [number, number][]): void {
  const sorted = cells.slice().sort((a, b) => a[1] - b[1] || a[0] - b[0]);
  for (let i = 0; i < sorted.length; ) {
    const [r, c] = sorted[i]!;
    let j = i + 1;
    while (j < sorted.length && sorted[j]![1] === c && sorted[j]![0] === r + (j - i)) j++;
    m.updateRangeStyle(area(s, r, c, j - i), 'num_fmt', RAW);
    i = j;
  }
}

export function spillOf(m: Model, s: number, r: number, c: number): [number, number] | undefined {
  const a = m.getCellArrayStructure(s, r + 1, c + 1);
  if (typeof a === 'string') return undefined;
  const d = 'DynamicAnchor' in a ? a.DynamicAnchor : 'ArrayAnchor' in a ? a.ArrayAnchor : undefined;
  return d && (d[0] > 1 || d[1] > 1) ? [d[1], d[0]] : undefined;
}

/** Creates and titles every tab, then the names. */
export function skeleton(m: Model, s: Sheet, problems: string[]): void {
  s.tabs.forEach((_, i) => i && m.newSheet());
  s.tabs.forEach((_, i) => m.renameSheet(i, `~tab~${i}`));
  s.tabs.forEach((t, i) => {
    if (!attempt(() => m.renameSheet(i, t.title))) problems.push(`The tab title ${t.title} can't be used in formulas`);
  });
  for (const [name, v] of Object.entries(s.names ?? {})) {
    const to = parseTarget(v);
    const tab = to && s.tabs.find((t) => sameTab(t.title, to.tab ?? ''));
    if (!to || !tab || !attempt(() => m.newDefinedName({ name, formula: targetText(tab.title, to.range) })))
      problems.push(`The name ${name} can't be used in formulas`);
  }
}

export const cellsOf = (t: Tab, inputs: Props): Cell[][] => (t.from !== undefined ? sourceGrid(t, inputs) : (t.rows ?? []));

export function load(m: Model, s: Sheet, grids: Cell[][][]): void {
  m.pauseEvaluation();
  s.tabs.forEach((t, i) => {
    const dates = dateColumns(t);
    const src = t.from !== undefined;
    grids[i]!.forEach((row, r) =>
      row.forEach((v, c) => {
        const x = inputOf(v, dates.has(c), src);
        if (x) attempt(() => m.setUserInput(i, r + 1, c + 1, x));
      }),
    );
  });
  m.resumeEvaluation();
  m.evaluate();
}

/** A computed grid with what only a viewer needs. */
export interface Shown extends Grid {
  /** Formats the engine inferred, such as for `=TODAY()`. */
  formats?: Record<string, string>;
}

interface Live {
  m: Model;
  shape: string;
  grids: Cell[][][];
  dates: Set<number>[];
  problems: string[];
  inferred: Map<string, string>[];
}

const shapeOf = (s: Sheet): string =>
  JSON.stringify([s.names ?? {}, s.tabs.map((t) => [t.id, t.title, t.from !== undefined, [...dateColumns(t)]])]);

function note(m: Model, i: number, r: number, c: number, seen: Map<string, string>): void {
  if (m.getCellType(i, r + 1, c + 1) !== 1 || /^-?[\d.]+$/u.test(m.getFormattedCellValue(i, r + 1, c + 1))) return;
  const f = m.getCellStyle(i, r + 1, c + 1).style.num_fmt;
  if (isDateCode(f)) seen.set(addr(r, c), f);
}

function open(s: Sheet, grids: Cell[][][]): Live {
  const m = newModel();
  try {
    const problems: string[] = [];
    skeleton(m, s, problems);
    load(m, s, grids);
    const inferred = s.tabs.map((t, i) => {
      const seen = new Map<string, string>();
      const cells: [number, number][] = [];
      if (t.from === undefined)
        grids[i]!.forEach((row, r) =>
          row.forEach((v, c) => {
            if (!isFormula(v)) return;
            cells.push([r, c]);
            note(m, i, r, c, seen);
          }),
        );
      expose(m, i, cells);
      return seen;
    });
    return { m, shape: shapeOf(s), grids, dates: s.tabs.map(dateColumns), problems, inferred };
  } catch (e) {
    try {
      survive(e);
    } finally {
      free(m);
    }
    throw e;
  }
}

/** Applies the differences to a live model. False when a rebuild is better. */
function update(l: Live, s: Sheet, grids: Cell[][][]): boolean {
  const edits: [number, number, number, Cell][] = [];
  for (let i = 0; i < grids.length; i++) {
    const [a, b] = [l.grids[i]!, grids[i]!];
    for (let r = 0; r < Math.max(a.length, b.length); r++) {
      const [x, y] = [a[r] ?? [], b[r] ?? []];
      if (x === y) continue;
      for (let c = 0; c < Math.max(x.length, y.length); c++)
        if ((x[c] ?? null) !== (y[c] ?? null)) {
          if (edits.length > 2000) return false;
          edits.push([i, r, c, y[c] ?? null]);
        }
    }
  }
  if (!edits.length) return true;
  const fresh = new Map<number, [number, number][]>();
  l.m.pauseEvaluation();
  for (const [i, r, c, v] of edits) {
    const src = s.tabs[i]!.from !== undefined;
    const x = inputOf(v, l.dates[i]!.has(c), src);
    l.inferred[i]!.delete(addr(r, c));
    if (!src && isFormula(v)) l.m.updateRangeStyle(area(i, r, c), 'num_fmt', 'general');
    if (!x || !attempt(() => l.m.setUserInput(i, r + 1, c + 1, x))) l.m.rangeClearContents(i, r + 1, c + 1, r + 1, c + 1);
    if (!src && isFormula(v)) fresh.set(i, [...(fresh.get(i) ?? []), [r, c]]);
  }
  l.m.resumeEvaluation();
  l.m.evaluate();
  for (const [i, cells] of fresh) {
    for (const [r, c] of cells) note(l.m, i, r, c, l.inferred[i]!);
    expose(l.m, i, cells);
  }
  l.grids = grids;
  return true;
}

function collect(l: Live, s: Sheet, view: boolean): Computed {
  const problems = [...l.problems];
  let budget = SHEET_LIMITS.cells;
  const grids = s.tabs.map((t, i): Shown => {
    const src = l.grids[i]!;
    const g: Shown = { id: t.id, title: t.title, header: t.header !== false, values: [] };
    if (t.from !== undefined) return { ...g, values: src };
    const errors: Record<string, string> = {};
    const formats: Record<string, string> = {};
    const dates = l.dates[i]!;
    const values: Cell[][] = src.map((row) => row.map((v) => (isFormula(v) ? null : literal(v))));
    const put = (r: number, c: number, from: string, spilled = false): void => {
      const got = spilled ? readSpilled(l.m, i, r, c) : readCell(l.m, i, r, c);
      while (values.length <= r) values.push([]);
      const row = values[r]!;
      while (row.length <= c) row.push(null);
      let v = got.v;
      if (typeof v === 'number' && dates.has(c)) v = isoOf(v) ?? v;
      row[c] = v;
      if (got.err) errors[addr(r, c)] = got.err;
      if (view && typeof v === 'number') {
        const f = l.inferred[i]!.get(from) ?? (got.fmt && isDateCode(got.fmt) ? got.fmt : undefined);
        if (f) formats[addr(r, c)] = f;
      }
    };
    src.forEach((row, r) =>
      row.forEach((v, c) => {
        if (!isFormula(v)) return;
        const at = addr(r, c);
        put(r, c, at);
        if (unusable(v)) errors[at] = '#ERROR!';
        const spill = spillOf(l.m, i, r, c);
        if (!spill) return;
        const [h, w] = spill;
        if (h * w > budget || r + h > SHEET_LIMITS.height || c + w > SHEET_LIMITS.width) {
          values[r]![c] = null;
          errors[at] = '#SPILL!';
          return;
        }
        budget -= h * w;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x || y) put(r + y, c + x, at, true);
      }),
    );
    g.values = values;
    if (Object.keys(errors).length) {
      g.errors = errors;
      problems.push(errorNote(g)!);
    }
    if (Object.keys(formats).length) g.formats = formats;
    return g;
  });
  return { grids, names: s.names ?? {}, problems };
}

/** Calculates a workbook once. */
export function calculate(s: Sheet, inputs: Props = {}): Computed {
  if (!s.tabs.length) return { grids: [], names: {}, problems: [] };
  return guard(() => {
    const l = open(s, s.tabs.map((t) => cellsOf(t, inputs)));
    try {
      return collect(l, s, false);
    } catch (e) {
      survive(e);
      throw e;
    } finally {
      free(l.m);
    }
  });
}

/** Keeps one workbook loaded so that edits recalculate quickly. */
export class Session {
  private live: Live | undefined;

  run(s: Sheet, inputs: Props = {}): Computed {
    if (!s.tabs.length) {
      this.close();
      return { grids: [], names: {}, problems: [] };
    }
    return guard(() => {
      const grids = s.tabs.map((t) => cellsOf(t, inputs));
      if (this.live && (this.live.shape !== shapeOf(s) || !update(this.live, s, grids))) this.close();
      this.live ??= open(s, grids);
      return collect(this.live, s, true);
    });
  }

  close(): void {
    free(this.live?.m);
    this.live = undefined;
  }
}

/** Inserts or deletes rows or columns, with the engine rewriting formulas. */
export function reshapeSheet(s: Sheet, id: string, how: Reshape): Sheet {
  const at = s.tabs.findIndex((t) => t.id === id);
  if (at < 0) throw new DocError('not-found', `There is no tab ${id}`);
  const target = s.tabs[at]!;
  const grids = s.tabs.map((t) => (t.rows ?? []).map((row) => row.map((v) => (isFormula(v) && !unusable(v) ? v : null))));
  if (!grids.some((g) => widthOf(trim(g)) > 0)) return reshape(s, id, how);
  return guard(() => {
    const m = newModel();
    try {
      skeleton(m, s, []);
      load(m, { ...s, tabs: s.tabs.map((t) => ({ id: t.id, title: t.title })) }, grids);
      const before = grids.map((g, i) => g.map((row, r) => row.map((v, c) => (v === null ? '' : m.getCellContent(i, r + 1, c + 1)))));
      m.pauseEvaluation();
      const n = Math.abs(how.n);
      if (how.axis === 'row') how.n > 0 ? m.insertRows(at, how.at + 1, n) : m.deleteRows(at, how.at + 1, n);
      else how.n > 0 ? m.insertColumns(at, how.at + 1, n) : m.deleteColumns(at, how.at + 1, n);
      const back = (i: number): number => (how.n > 0 ? (i >= how.at + how.n ? i - how.n : i) : i >= how.at ? i - how.n : i);
      const index = new Map(s.tabs.map((t, i) => [t.id, i]));
      return reshape(s, id, how, (f, t, r, c) => {
        const i = index.get(t.id)!;
        const [r0, c0] = i !== at ? [r, c] : how.axis === 'row' ? [back(r), c] : [r, back(c)];
        const was = before[i]![r0]?.[c0];
        if (!was || (i === at && moved(how.axis === 'row' ? r0 : c0, how) === undefined)) return reshapeFormula(f, t.title, target.title, how);
        const now = m.getCellContent(i, r + 1, c + 1);
        return now === was || !isFormula(now) ? f : now;
      });
    } catch (e) {
      survive(e);
      throw e;
    } finally {
      free(m);
    }
  });
}
