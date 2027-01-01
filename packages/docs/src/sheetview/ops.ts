// Clipboard, fill, and sorting over cells.
import { area, cellAt, idFor, isFormula, isoOf, nameProblem, serialOf, shiftFormula, takenNames, targetText, typed, type Cell, type Range, type Sheet, type Styler, type Tab } from '../sheet/index.js';
import { split, join } from '../sheetcalc/csv.js';
import type { Props } from '../json.js';

export type Edits = [number, number, Cell][];

export interface Clip {
  text: string;
  from: Range;
  tab: string;
  cells: Cell[][];
  cut: boolean;
}

export function grab(rows: Cell[][] | undefined, g: Range): Cell[][] {
  return Array.from({ length: g.r1 - g.r0 + 1 }, (_, r) => Array.from({ length: g.c1 - g.c0 + 1 }, (_, c) => cellAt(rows, g.r0 + r, g.c0 + c)));
}

export const clipText = (rows: string[][]): string => join(rows, '\t');
const norm = (t: string): string => t.replace(/\r\n/gu, '\n').replace(/\n$/u, '');
export const sameClip = (clip: Clip | undefined, text: string): clip is Clip => Boolean(clip && norm(clip.text) === norm(text));

export const moved = (v: Cell, dr: number, dc: number): Cell => (isFormula(v) ? shiftFormula(v, dr, dc) : v);

/** Where pasted cells land, repeating to fill a larger selection. */
export function paste(cells: Cell[][], to: Range, from?: Range): { edits: Edits; range: Range } {
  const h = cells.length;
  const w = cells.reduce((n, r) => Math.max(n, r.length), 0);
  if (!h || !w) return { edits: [], range: to };
  const [th, tw] = [to.r1 - to.r0 + 1, to.c1 - to.c0 + 1];
  const tile = area(to) > 1 && th % h === 0 && tw % w === 0;
  const [H, W] = tile ? [th, tw] : [h, w];
  const edits: Edits = [];
  for (let r = 0; r < H; r++)
    for (let c = 0; c < W; c++) {
      const [sr, sc] = [r % h, c % w];
      const v = cells[sr]![sc] ?? null;
      const [y, x] = [to.r0 + r, to.c0 + c];
      edits.push([y, x, from ? moved(v, y - from.r0 - sr, x - from.c0 - sc) : v]);
    }
  return { edits, range: { r0: to.r0, c0: to.c0, r1: to.r0 + H - 1, c1: to.c0 + W - 1 } };
}

export const parseClip = (text: string, at: Range, st: Styler): Cell[][] =>
  split(text, '\t').map((row, r) => row.map((f, c) => typed(f, st.at(at.r0 + r, at.c0 + c))));

export function clear(rows: Cell[][] | undefined, g: Range): Edits {
  const out: Edits = [];
  for (let r = g.r0; r <= Math.min(g.r1, (rows?.length ?? 0) - 1); r++)
    for (let c = g.c0; c <= Math.min(g.c1, rows![r]!.length - 1); c++) if (cellAt(rows, r, c) !== null) out.push([r, c, null]);
  return out;
}

/** Continues one line of cells `n` steps past its end. */
function extend(line: Cell[], n: number, shift: (v: Cell, by: number) => Cell, series: boolean): Cell[] {
  const k = line.length;
  const nums = line.every((v) => typeof v === 'number') ? (line as number[]) : undefined;
  const dates = line.map((v) => (typeof v === 'string' && v.length === 10 ? serialOf(v) : undefined));
  const step = (xs: number[]): number => (xs[xs.length - 1]! - xs[0]!) / (xs.length - 1);
  return Array.from({ length: n }, (_, i) => {
    const j = i % k;
    const v = line[j]!;
    if (series && nums && k > 1) return Number((nums[k - 1]! + step(nums) * (i + 1)).toPrecision(15));
    if (series && dates.every((d) => d !== undefined)) {
      const ds = dates as number[];
      return isoOf(ds[k - 1]! + (k > 1 ? step(ds) : 1) * (i + 1)) ?? v;
    }
    if (series && k === 1 && typeof v === 'string' && !isFormula(v)) {
      const m = /^(.*\D)(\d{1,9})$/u.exec(v);
      if (m) return `${m[1]}${String(Number(m[2]) + i + 1).padStart(m[2]!.length, '0')}`;
    }
    return shift(v, k + i - j);
  });
}

/** Fills from `src` out to `to`, which contains it. */
export function fillTo(rows: Cell[][] | undefined, src: Range, to: Range, series = true): Edits {
  const out: Edits = [];
  const run = (vertical: boolean, dir: 1 | -1, n: number): void => {
    if (n <= 0) return;
    const [a0, a1, b0, b1] = vertical ? [src.c0, src.c1, src.r0, src.r1] : [src.r0, src.r1, src.c0, src.c1];
    for (let a = a0; a <= a1; a++) {
      const idx = Array.from({ length: b1 - b0 + 1 }, (_, i) => (dir > 0 ? b0 + i : b1 - i));
      const line = idx.map((b) => (vertical ? cellAt(rows, b, a) : cellAt(rows, a, b)));
      const more = extend(line, n, (v, by) => (vertical ? moved(v, by * dir, 0) : moved(v, 0, by * dir)), series && (dir > 0 || line.length > 1));
      more.forEach((v, i) => {
        const b = dir > 0 ? b1 + 1 + i : b0 - 1 - i;
        out.push(vertical ? [b, a, v] : [a, b, v]);
      });
    }
  };
  run(true, 1, to.r1 - src.r1);
  run(true, -1, src.r0 - to.r0);
  run(false, 1, to.c1 - src.c1);
  run(false, -1, src.c0 - to.c0);
  return out;
}

/** The range a fill drag covers. */
export function fillRange(src: Range, r: number, c: number): Range {
  const [dr, dc] = [r > src.r1 ? r - src.r1 : r < src.r0 ? r - src.r0 : 0, c > src.c1 ? c - src.c1 : c < src.c0 ? c - src.c0 : 0];
  if (Math.abs(dr) >= Math.abs(dc)) return dr > 0 ? { ...src, r1: r } : dr < 0 ? { ...src, r0: r } : src;
  return dc > 0 ? { ...src, c1: c } : { ...src, c0: c };
}

/** Sorts the rows of a range by one column. */
export function sortRows(rows: Cell[][] | undefined, values: Cell[][], g: Range, by: number, desc: boolean): Edits {
  const rank = (v: Cell): number => (v === null ? 3 : typeof v === 'number' ? 0 : typeof v === 'string' ? 1 : 2);
  const order = Array.from({ length: g.r1 - g.r0 + 1 }, (_, i) => g.r0 + i).sort((a, b) => {
    const [x, y] = [cellAt(values, a, by), cellAt(values, b, by)];
    if (x === null || y === null) return rank(x) - rank(y);
    const d = rank(x) - rank(y) || (typeof x === 'string' ? x.localeCompare(y as string, undefined, { numeric: true }) : Number(x) - Number(y));
    return desc ? -d : d;
  });
  const out: Edits = [];
  order.forEach((from, i) => {
    const to = g.r0 + i;
    for (let c = g.c0; c <= g.c1; c++) out.push([to, c, moved(cellAt(rows, from, c), to - from, 0)]);
  });
  return out;
}

/** The next stop for Mod+arrow. */
export function edge(values: Cell[][], r: number, c: number, dr: number, dc: number, H: number, W: number): [number, number] {
  const has = (y: number, x: number): boolean => cellAt(values, y, x) !== null;
  const ok = (y: number, x: number): boolean => y >= 0 && x >= 0 && y < H && x < W;
  if (!ok(r + dr, c + dc)) return [r, c];
  const run = has(r, c) && has(r + dr, c + dc);
  r += dr;
  c += dc;
  while (ok(r + dr, c + dc) && (run ? has(r + dr, c + dc) : !has(r, c))) {
    r += dr;
    c += dc;
  }
  return [r, c];
}

/** A binding for a range: the tab itself, or a name for the range. */
export function bindRange(s: Sheet, t: Tab, g: Range | undefined, meta: Props): { sheet: Sheet; name: string } {
  if (!g) return { sheet: s, name: t.id };
  const ref = targetText(t.title, g);
  const hit = Object.entries(s.names ?? {}).find(([, v]) => v === ref);
  if (hit) return { sheet: s, name: hit[0] };
  let name = idFor(`${t.id}_range`, takenNames(s, meta));
  if (nameProblem(name)) name = `_${name}`;
  return { sheet: { ...s, names: { ...s.names, [name]: ref } }, name };
}

export function freshTitle(s: Sheet, base = 'Sheet'): string {
  const used = new Set(s.tabs.map((t) => t.title.toLowerCase()));
  const b = base.replace(/[[\]:*?/\\]/gu, ' ').replace(/^'+|'+$/gu, '').trim().slice(0, 27) || 'Sheet';
  if (base !== 'Sheet' && !used.has(b.toLowerCase())) return b;
  for (let i = base === 'Sheet' ? s.tabs.length + 1 : 2; ; i++) {
    const t = base === 'Sheet' ? `Sheet${i}` : `${b} ${i}`;
    if (!used.has(t.toLowerCase())) return t;
  }
}

export const FUNCTIONS = 'ABS AND AVERAGE AVERAGEIF AVERAGEIFS CEILING CHOOSE CONCAT CONCATENATE COUNT COUNTA COUNTBLANK COUNTIF COUNTIFS DATE DATEDIF DAY DAYS EDATE EOMONTH FILTER FIND FLOOR FV HLOOKUP IF IFERROR IFNA IFS INDEX INT IPMT IRR ISBLANK ISERROR ISNUMBER ISTEXT LARGE LEFT LEN LET LOWER MATCH MAX MAXIFS MEDIAN MID MIN MINIFS MOD MONTH NETWORKDAYS NOT NOW NPV OR PMT POWER PRODUCT PROPER PV RAND RANDBETWEEN RANK REPLACE RIGHT ROUND ROUNDDOWN ROUNDUP SEARCH SEQUENCE SMALL SORT SQRT STDEV SUBSTITUTE SUBTOTAL SUM SUMIF SUMIFS SUMPRODUCT SWITCH TEXT TEXTJOIN TODAY TRANSPOSE TRIM UNIQUE UPPER VALUE VLOOKUP WEEKDAY XLOOKUP XMATCH YEAR'.split(' ');
