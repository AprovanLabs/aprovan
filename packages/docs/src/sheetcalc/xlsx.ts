// One-off conversion to and from Excel workbooks.
import { Model, type CellStyle, type Color } from '@ironcalc/wasm-xlsx';
import { DocError, put, type Props } from '../json.js';
import { excelCode, isDateCode, styler } from '../sheet/format.js';
import { asText, COLOR, idFor, isFormula, nameProblem, SHEET_LIMITS, titleProblem, trim, widthOf, type Cell, type Column, type Sheet, type Style, type StyleRange, type Tab } from '../sheet/model.js';
import { colIndex, colName, MAX_COL, MAX_ROW, parseRange, parseTarget, rangeText, sameTab, targetText } from '../sheet/refs.js';
import { isoOf, serialOf } from '../sheet/values.js';
import { area, attempt, cellsOf, dateColumns, expose, free, guard, load, newModel, readCell, skeleton, unusable } from './engine.js';
import { survive } from './wasm.js';

export const MAX_XLSX = 10 * 1024 * 1024;
const MAX_UNPACKED = 100 * 1024 * 1024;
const MAX_STYLES = 300;

export interface XlsxImport {
  sheet: Sheet;
  /** What was left out or simplified. */
  notes: string[];
}
export interface XlsxExport {
  bytes: Uint8Array;
  notes: string[];
}

/** The entries of a zip's central directory. */
function entries(b: Uint8Array): { name: string; size: number }[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = b.length - 22;
  while (at >= 0 && v.getUint32(at, true) !== 0x06054b50) at--;
  if (at < 0) throw new DocError('invalid', "That isn't an xlsx file");
  const n = v.getUint16(at + 10, true);
  let p = v.getUint32(at + 16, true);
  const out: { name: string; size: number }[] = [];
  for (let i = 0; i < n && p + 46 <= b.length && v.getUint32(p, true) === 0x02014b50; i++) {
    const len = v.getUint16(p + 28, true);
    out.push({ name: String.fromCharCode(...b.subarray(p + 46, p + 46 + Math.min(len, 300))), size: v.getUint32(p + 24, true) });
    p += 46 + len + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
  }
  return out;
}

const PARTS: [RegExp, string][] = [
  [/^xl\/charts\/chart/u, 'charts'],
  [/^xl\/media\//u, 'images'],
  [/^xl\/pivotTables\//u, 'pivot tables'],
  [/^xl\/(?:comments|threadedComments)/u, 'comments'],
  [/^xl\/vbaProject/u, 'macros'],
  [/^xl\/externalLinks\//u, 'links to other workbooks'],
  [/^xl\/tables\//u, 'Excel tables (their cells came in)'],
];

const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

const BACK: Record<string, string> = { '"$"#,##0.00': 'usd', '$#,##0.00': 'usd', '#,##0': 'integer', '0.0%': 'percent', '#,##0.00': 'number', '0.0"×"': 'ratio' };

function colorOf(m: Model, c: Color | null | undefined): string | undefined {
  if (c === undefined || c === null) return undefined;
  let out = '';
  attempt(() => (out = m.resolveColor(c)));
  return COLOR.test(out) ? out.toLowerCase() : undefined;
}

function styleOf(m: Model, st: CellStyle): Style {
  const o: Style = {};
  if (st.font?.b) o.bold = true;
  if (st.font?.i) o.italic = true;
  const color = colorOf(m, st.font?.color);
  if (color && color !== '#000000') o.color = color;
  const fill = colorOf(m, st.fill?.color);
  if (fill && fill !== '#ffffff') o.fill = fill;
  const al = st.alignment?.horizontal;
  if (al === 'left' || al === 'center' || al === 'right') o.align = al;
  if (st.alignment?.wrap_text) o.wrap = true;
  const f = st.num_fmt;
  if (f && !/^(?:general|@)$/iu.test(f) && f.length <= 100) o.format = BACK[f] ?? f;
  return o;
}

const hasDate = (f: string | undefined): boolean => f !== undefined && isDateCode(f) && /[yd]/iu.test(f.replace(/"[^"]*"/gu, ''));

/** Groups equal styles into column settings and rectangles. */
function gather(styles: Map<number, Style>[], width: number): { columns: Record<string, Column>; ranges: StyleRange[]; dropped: number } {
  const columns: Record<string, Column> = {};
  const key = (s: Style): string => JSON.stringify(s);
  // A format most of a column shares becomes the column's.
  for (let c = 0; c < width; c++) {
    const tally = new Map<string, number>();
    let n = 0;
    styles.forEach((row, r) => {
      const s = row.get(c);
      if (r === 0 || !s) return;
      n++;
      if (s.format) tally.set(s.format, (tally.get(s.format) ?? 0) + 1);
    });
    const top = [...tally].sort((a, b) => b[1] - a[1])[0];
    if (!top || top[1] * 2 < n) continue;
    const col: Column = hasDate(top[0]) ? { type: 'date' } : {};
    if (!(col.type && /^(?:yyyy-mm-dd|mm-dd-yy|m\/d\/yyyy)$/iu.test(top[0]))) col.format = top[0];
    columns[colName(c)] = col;
    for (const row of styles) {
      const s = row.get(c);
      if (s?.format === top[0]) delete s.format;
    }
  }
  type Run = { r0: number; r1: number; c0: number; c1: number; k: string; s: Style };
  const done: Run[] = [];
  let open = new Map<string, Run>();
  styles.forEach((row, r) => {
    const next = new Map<string, Run>();
    const cs = [...row.keys()].sort((a, b) => a - b);
    for (let i = 0; i < cs.length; i++) {
      const s = row.get(cs[i]!)!;
      const k = key(s);
      if (k === '{}') continue;
      let j = i;
      while (j + 1 < cs.length && cs[j + 1] === cs[j]! + 1 && key(row.get(cs[j + 1]!)!) === k) j++;
      const id = `${cs[i]}:${cs[j]}:${k}`;
      const up = open.get(id);
      if (up) {
        up.r1 = r;
        open.delete(id);
        next.set(id, up);
      } else next.set(id, { r0: r, r1: r, c0: cs[i]!, c1: cs[j]!, k, s });
      i = j;
    }
    done.push(...open.values());
    open = next;
  });
  done.push(...open.values());
  done.sort((a, b) => a.r0 - b.r0 || a.c0 - b.c0);
  return {
    columns,
    ranges: done.slice(0, MAX_STYLES).map(({ k: _, s, ...g }) => ({ at: rangeText(g), ...s })),
    dropped: Math.max(0, done.length - MAX_STYLES),
  };
}

const unsupported = (e: string | undefined): boolean => e === '#NAME?' || e === '#N/IMPL!' || e === '#ERROR!' || e === '#NIMPL!';

/** Reads an Excel workbook into a new sheet. */
export function readXlsx(bytes: Uint8Array, taken: string[] = []): XlsxImport {
  if (bytes.length > MAX_XLSX) throw new DocError('invalid', 'That file is larger than 10 MB');
  const list = entries(bytes);
  if (!list.some((e) => e.name === 'xl/workbook.xml')) throw new DocError('invalid', "That isn't an xlsx file");
  if (list.reduce((n, e) => n + e.size, 0) > MAX_UNPACKED) throw new DocError('invalid', 'That workbook is too large');
  const notes: string[] = [];
  const left = PARTS.filter(([re]) => list.some((e) => re.test(e.name))).map(([, n]) => n);
  return guard(() => {
    let m: Model;
    try {
      m = Model.fromXlsx(bytes, 'book', 'en', 'UTC', 'en');
    } catch (e) {
      survive(e);
      throw new DocError('invalid', "That xlsx file can't be read");
    }
    try {
      const props = m.getWorksheetsProperties();
      if (props.length > SHEET_LIMITS.tabs) notes.push(`Only the first ${SHEET_LIMITS.tabs} tabs came in`);
      const shift = m.getDateSystem() === 'Excel1904' ? 1462 : 0;
      const used = [...taken];
      let cells = 0;
      let formulas = 0;
      let far = false;
      const found = props.slice(0, SHEET_LIMITS.tabs).map((p, i) => {
        const at: [number, number][] = [];
        let last = SHEET_LIMITS.width;
        attempt(() => {
          m.setSelectedSheet(i);
          m.onNavigateToSheetCorner(true, false);
          last = m.getSelectedCell()[2] ?? last;
        });
        for (let c = 1; c <= Math.min(last, MAX_COL); c++) {
          const rs = m.getRowsWithData(i, c);
          for (const r of rs) {
            if (c > SHEET_LIMITS.width || r > SHEET_LIMITS.height) {
              far = true;
              continue;
            }
            if (++cells > SHEET_LIMITS.cells) throw new DocError('invalid', `That workbook has more than ${SHEET_LIMITS.cells} cells`);
            at.push([r - 1, c - 1]);
          }
        }
        return { p, i, at };
      });
      if (far) notes.push('Cells too far down or to the right were left out');
      // Results saved in the file stand in for formulas this engine lacks.
      type Got = { r: number; c: number; f?: string; child: boolean; style: Style; saved?: { v: Cell; err?: string } };
      const read = found.map(({ i, at }) => {
        const got: Got[] = at.map(([r, c]) => {
          const a = m.getCellArrayStructure(i, r + 1, c + 1);
          const child = typeof a !== 'string' && ('DynamicChild' in a || 'ArrayChild' in a);
          const text = m.getCellContent(i, r + 1, c + 1);
          const st = m.getCellStyle(i, r + 1, c + 1).style;
          const g: Got = { r, c, child, style: styleOf(m, st) };
          if (!child && isFormula(text) && !st.quote_prefix) g.f = text;
          return g;
        });
        expose(m, i, got.filter((g) => !g.child && m.getCellType(i, g.r + 1, g.c + 1) === 1).map((g) => [g.r, g.c]));
        for (const g of got) if (g.f) g.saved = readCell(m, i, g.r, g.c);
        return got;
      });
      m.evaluate();
      let [swapped, merged, hidden, cond, links, dropped, named] = [0, 0, 0, 0, 0, 0, 0];
      const tabs: Tab[] = found.map(({ p, i }) => {
        const got = read[i]!;
        const id = idFor(p.name, used);
        used.push(id);
        const title = titleProblem(p.name) ? id.slice(0, 31) : p.name;
        const rows: Cell[][] = [];
        const styles: Map<number, Style>[] = [];
        for (const g of got) {
          while (styles.length <= g.r) styles.push(new Map());
          styles[g.r]!.set(g.c, g.style);
        }
        const width = got.reduce((n, g) => Math.max(n, g.c + 1), 0);
        const dated = new Map(got.filter((g) => hasDate(g.style.format)).map((g) => [`${g.r},${g.c}`, g.style.format!]));
        const { columns, ranges, dropped: d } = gather(styles, width);
        dropped += d;
        for (const g of got) {
          if (g.child) continue;
          let now = readCell(m, i, g.r, g.c);
          let v: Cell;
          if (g.f && !unusable(g.f) && formulas < SHEET_LIMITS.formulas && !(unsupported(now.err) && g.saved && !g.saved.err && g.saved.v !== null)) {
            formulas++;
            v = g.f;
          } else {
            if (g.f) {
              swapped++;
              if (g.saved && !g.saved.err && g.saved.v !== null) now = g.saved;
            }
            v = typeof now.v === 'string' ? asText(now.v) : now.v;
            if (now.err) v = now.err;
            if (typeof v === 'number' && dated.has(`${g.r},${g.c}`)) {
              const iso = isoOf(v + shift);
              if (columns[colName(g.c)]?.type === 'date' && iso) v = iso;
              else v += shift;
            }
          }
          while (rows.length <= g.r) rows.push([]);
          const row = rows[g.r]!;
          while (row.length <= g.c) row.push(null);
          row[g.c] = v;
        }
        for (const run of m.getColumnSizes(i).runs) {
          if (run.size <= 0) continue;
          for (let c = run.first; c <= Math.min(run.last, Math.max(width, 1) + 5, SHEET_LIMITS.width); c++) {
            const k = colName(c - 1);
            columns[k] = { width: Math.round(Math.min(2000, Math.max(20, run.size))), ...columns[k] };
          }
        }
        const t: Tab = { id, title };
        const frozen = m.getFrozenRowsCount(i);
        if (frozen > 0) t.freeze = { rows: Math.min(frozen, 100) };
        if (Object.keys(columns).length) t.columns = columns;
        if (ranges.length) t.styles = ranges;
        t.rows = trim(rows);
        merged += m.getMergedCells(i).length;
        if (p.state !== 'visible') hidden++;
        attempt(() => (cond += m.getConditionalFormattingList(i).length));
        attempt(() => (links += m.getLinks(i).filter((l) => !l.dynamic).length));
        return t;
      });
      const names: Record<string, string> = {};
      for (const n of m.getDefinedNameList()) {
        if (n.hidden || n.name.startsWith('_xlnm')) continue;
        const to = parseTarget(n.formula);
        const tab = to?.tab === undefined ? undefined : tabs.find((t) => sameTab(t.title, to.tab!));
        if (!to || !tab || (n.scope !== undefined && n.scope !== null) || nameProblem(n.name) || used.some((u) => sameTab(u, n.name))) {
          named++;
          continue;
        }
        used.push(n.name);
        put(names, n.name, targetText(tab.title, to.range));
      }
      if (cond) left.push('conditional formatting');
      if (links) left.push(plural(links, 'link'));
      if (named) left.push(plural(named, 'named formula', 'named formulas'));
      if (dropped) left.push('some formatting');
      if (left.length) notes.unshift(`Left out: ${left.join(', ')}`);
      if (swapped) notes.push(`${plural(swapped, 'formula')} this sheet can't calculate came in as ${swapped === 1 ? 'its' : 'their'} last value`);
      if (merged) notes.push(`${plural(merged, 'merged cell')} ${merged === 1 ? 'was' : 'were'} split`);
      if (hidden) notes.push(`${plural(hidden, 'hidden tab')} ${hidden === 1 ? 'is' : 'are'} now visible`);
      return { sheet: { version: 1, ...(Object.keys(names).length ? { names } : {}), tabs }, notes };
    } catch (e) {
      survive(e);
      throw e;
    } finally {
      free(m);
    }
  });
}

function paint(m: Model, a: ReturnType<typeof area>, s: Style): void {
  const set = (k: string, v: string): void => void attempt(() => m.updateRangeStyle(a, k, v));
  if (s.bold !== undefined) set('font.b', String(s.bold));
  if (s.italic !== undefined) set('font.i', String(s.italic));
  if (s.color) set('font.color', s.color);
  if (s.fill) set('fill.color', s.fill);
  if (s.align) set('alignment.horizontal', s.align);
  if (s.wrap !== undefined) set('alignment.wrap_text', String(s.wrap));
  const code = s.format && excelCode(s.format);
  if (code) set('num_fmt', code);
}

/** Writes a workbook as an Excel file. */
export function writeXlsx(s: Sheet, inputs: Props = {}): XlsxExport {
  if (!s.tabs.length) throw new DocError('invalid', 'This workbook has no tabs');
  return guard(() => {
    const m = newModel();
    const notes: string[] = [];
    try {
      skeleton(m, s, notes);
      const grids = s.tabs.map((t) => cellsOf(t, inputs));
      load(m, s, grids);
      s.tabs.forEach((t, i) => {
        const g = grids[i]!;
        const [h, w] = [Math.max(g.length, 1), Math.max(widthOf(g), 1)];
        const st = styler(t);
        for (const k of Object.keys(t.columns ?? {})) {
          const c = colIndex(k);
          const col = c === undefined ? undefined : st.col(c);
          if (c === undefined || !col || c >= SHEET_LIMITS.width) continue;
          if (col.width) m.setColumnsWidth(i, c + 1, c + 1, col.width);
          const { width: _, type: __, ...style } = col;
          if (Object.keys(style).length) paint(m, area(i, 0, c, h), style);
        }
        for (const c of dateColumns(t)) {
          if (st.col(c)?.format) continue;
          const timed = g.some((row) => typeof row[c] === 'string' && (row[c] as string).length > 10 && serialOf(row[c] as string) !== undefined);
          paint(m, area(i, 0, c, h), { format: timed ? 'yyyy-mm-dd hh:mm' : 'yyyy-mm-dd' });
        }
        for (const range of t.styles ?? []) {
          const r = parseRange(range.at);
          if (!r) continue;
          const r1 = r.r1 === MAX_ROW - 1 ? Math.max(r.r0, h - 1) : Math.min(r.r1, SHEET_LIMITS.height);
          const c1 = r.c1 === MAX_COL - 1 ? Math.max(r.c0, w - 1) : Math.min(r.c1, SHEET_LIMITS.width);
          if ((r1 - r.r0 + 1) * (c1 - r.c0 + 1) > SHEET_LIMITS.cells * 2) continue;
          paint(m, area(i, r.r0, r.c0, r1 - r.r0 + 1, c1 - r.c0 + 1), styler({ id: '', title: '', styles: [range] }).at(r.r0, r.c0));
        }
        if (t.freeze?.rows) m.setFrozenRowsCount(i, t.freeze.rows);
        if (t.from !== undefined) notes.push(`${t.title} holds a copy of its data`);
      });
      const widgets = s.tabs.reduce((n, t) => n + (t.widgets?.length ?? 0), 0);
      if (widgets) notes.push(`Left out: ${plural(widgets, 'widget')}`);
      return { bytes: m.toXlsx(), notes };
    } catch (e) {
      survive(e);
      throw e;
    } finally {
      free(m);
    }
  });
}
