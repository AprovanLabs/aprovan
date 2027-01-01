// The shape of a workbook and how it is read from a file.
import { isProps, own, put, type Json, type Props } from '../json.js';
import type { Block } from '../parse.js';
import { asBlock, ITEM_ID } from '../typed/declared.js';
import { bindingOf, isVariableName, rootOf } from '../values.js';
import { addr, colIndex, formulaProblem, parseAddr, parseRange, parseTarget, sameTab } from './refs.js';

export type Cell = number | boolean | string | null;

export interface Style {
  bold?: boolean;
  italic?: boolean;
  color?: string;
  fill?: string;
  align?: 'left' | 'center' | 'right';
  wrap?: boolean;
  format?: string;
}
export interface Column extends Style {
  width?: number;
  type?: 'date';
}
export interface StyleRange extends Style {
  at: string;
}
export interface Spot {
  anchor: string;
  cols: number;
  rows: number;
}
export interface SheetWidget {
  id: string;
  at: Spot;
  block: Block;
}
export interface Tab {
  id: string;
  title: string;
  header?: boolean;
  from?: string;
  fields?: string[];
  freeze?: { rows?: number };
  columns?: Record<string, Column>;
  styles?: StyleRange[];
  rows?: Cell[][];
  widgets?: SheetWidget[];
}
export interface Sheet {
  version?: number;
  names?: Record<string, string>;
  tabs: Tab[];
}

export const SHEET_LIMITS = {
  bytes: 1024 * 1024,
  tabs: 32,
  cells: 100_000,
  formulas: 20_000,
  widgets: 100,
  /** Rows one direct `data` reference returns. */
  rows: 10_000,
  /** Furthest a stored cell may sit. */
  height: 100_000,
  width: 1000,
};

export const isFormula = (v: unknown): v is string =>
  typeof v === 'string' && v.length > 1 && v[0] === '=';

/** The value of a stored cell that isn't a formula. */
export const literal = (v: Cell | undefined): Cell =>
  v === undefined || v === '' ? null : typeof v === 'string' && v[0] === "'" ? v.slice(1) : v;

/** Stores text so it reads back as that text. */
export const asText = (s: string): Cell =>
  s === '' ? null : s[0] === '=' || s[0] === "'" ? `'${s}` : s;

export const isCell = (v: unknown): v is Cell =>
  v === null || typeof v === 'string' || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v));

export const cellAt = (rows: readonly (readonly Cell[])[] | undefined, r: number, c: number): Cell =>
  rows?.[r]?.[c] ?? null;

export function widthOf(rows: readonly (readonly Cell[])[] | undefined): number {
  let w = 0;
  for (const r of rows ?? []) if (r.length > w) w = r.length;
  return w;
}

/** Drops trailing empty cells and rows. */
export function trim(rows: Cell[][]): Cell[][] {
  const out = rows.map((row) => {
    let n = row.length;
    while (n > 0 && (row[n - 1] === null || row[n - 1] === undefined || row[n - 1] === '')) n--;
    return n === row.length ? row : row.slice(0, n);
  });
  let n = out.length;
  while (n > 0 && !out[n - 1]!.length) n--;
  return n === out.length ? out : out.slice(0, n);
}

/** A copy of `rows` with cells changed. Untouched rows are shared. */
export function setCells(rows: readonly Cell[][] | undefined, cells: Iterable<[number, number, Cell]>): Cell[][] {
  const out = (rows ?? []).slice();
  const mine = new Set<number>();
  for (const [r, c, v] of cells) {
    if (v === null && cellAt(out, r, c) === null) continue;
    while (out.length <= r) out.push([]);
    if (!mine.has(r)) {
      out[r] = out[r]!.slice();
      mine.add(r);
    }
    const row = out[r]!;
    while (row.length <= c) row.push(null);
    row[c] = v === '' ? null : v;
  }
  return trim(out);
}

export const COLOR = /^#[0-9a-fA-F]{6}$/u;

export function titleProblem(t: unknown): string | undefined {
  if (typeof t !== 'string' || !t.trim()) return 'A tab needs a title';
  if (t.length > 31) return 'A tab title has at most 31 characters';
  if (/[[\]:*?/\\]/u.test(t)) return "A tab title can't contain [ ] : * ? / \\";
  if (t.startsWith("'") || t.endsWith("'")) return "A tab title can't start or end with '";
  return undefined;
}

export function nameProblem(n: string): string | undefined {
  if (!isVariableName(n)) return `${n} isn't a usable name. Use letters, digits, and _`;
  if (parseAddr(n) || /^(?:[rc]|r\d*c\d*|true|false)$/iu.test(n))
    return `${n} can't be a name because formulas read it as something else`;
  return undefined;
}

/** A fresh id from a title. */
export function idFor(title: string, taken: Iterable<string>): string {
  const used = new Set([...taken].map((t) => t.toLowerCase()));
  let base = title
    .normalize('NFKD')
    .replace(/[^\w]+/gu, '_')
    .replace(/^_+|_+$/gu, '')
    .toLowerCase()
    .slice(0, 40);
  if (!base) base = 'tab';
  if (!isVariableName(base)) base = `t_${base}`;
  let id = base;
  for (let i = 2; used.has(id.toLowerCase()); i++) id = `${base}_${i}`;
  return id;
}

/** Every name a workbook and its file use. */
export function takenNames(s: Sheet, meta: Props = {}): string[] {
  const keys = (v: Json | undefined): string[] => (isProps(v) ? Object.keys(v) : []);
  return [
    ...keys(own(meta, 'state')),
    ...keys(own(meta, 'data')),
    ...Object.keys(s.names ?? {}),
    ...s.tabs.flatMap((t) => [t.id, ...(t.widgets ?? []).map((w) => w.id)]),
  ];
}

// ---- Reading ----

function styleProblems(s: Props, where: string, say: (m: string) => void): void {
  for (const k of ['bold', 'italic', 'wrap'])
    if (s[k] !== undefined && typeof s[k] !== 'boolean') say(`${where}: ${k} is true or false`);
  for (const k of ['color', 'fill'])
    if (s[k] !== undefined && !(typeof s[k] === 'string' && COLOR.test(s[k] as string)))
      say(`${where}: ${k} is a color like #1d4ed8`);
  if (s['align'] !== undefined && !['left', 'center', 'right'].includes(s['align'] as string))
    say(`${where}: align is left, center, or right`);
  if (s['format'] !== undefined && (typeof s['format'] !== 'string' || (s['format'] as string).length > 100))
    say(`${where}: format is a name such as usd or an Excel format code`);
}

/** Only the usable style fields. */
export function cleanStyle(s: unknown): Style {
  const out: Style = {};
  if (!isProps(s)) return out;
  if (typeof s['bold'] === 'boolean') out.bold = s['bold'];
  if (typeof s['italic'] === 'boolean') out.italic = s['italic'];
  if (typeof s['wrap'] === 'boolean') out.wrap = s['wrap'];
  if (typeof s['color'] === 'string' && COLOR.test(s['color'])) out.color = s['color'];
  if (typeof s['fill'] === 'string' && COLOR.test(s['fill'])) out.fill = s['fill'];
  if (s['align'] === 'left' || s['align'] === 'center' || s['align'] === 'right') out.align = s['align'];
  if (typeof s['format'] === 'string' && s['format'] && s['format'].length <= 100) out.format = s['format'];
  return out;
}

const whole = (v: unknown, lo: number, hi: number): v is number =>
  Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;

export interface Read {
  /** The workbook with unusable parts left out. */
  sheet: Sheet;
  problems: string[];
  /** True when writing `sheet` back would lose something. */
  lossy: boolean;
}

/**
 * Reads workbook content. Usable parts come through with their unknown
 * keys, and each unusable part is reported.
 */
export function readSheet(content: Props, meta: Props = {}): Read {
  const problems: string[] = [];
  let lossy = false;
  const note = (m: string): void => {
    if (problems.length < 50) problems.push(m);
  };
  const say = (m: string): void => {
    lossy = true;
    note(m);
  };
  const used = new Map<string, string>();
  for (const k of ['state', 'data']) {
    const v = own(meta, k);
    if (isProps(v)) for (const n of Object.keys(v)) used.set(n.toLowerCase(), k);
  }
  const claim = (n: string, what: string): boolean => {
    const was = used.get(n.toLowerCase());
    if (was) {
      say(`${n} is already used by ${was}`);
      return false;
    }
    used.set(n.toLowerCase(), what);
    return true;
  };

  const rawTabs = own(content, 'tabs');
  if (rawTabs !== undefined && !Array.isArray(rawTabs)) say('sheet.tabs must be a list');
  const list = Array.isArray(rawTabs) ? rawTabs : [];
  if (list.length > SHEET_LIMITS.tabs) say(`A workbook has at most ${SHEET_LIMITS.tabs} tabs`);
  const tabs: Tab[] = [];
  let cells = 0;
  let formulas = 0;
  let widgets = 0;
  const data = own(meta, 'data');

  list.slice(0, SHEET_LIMITS.tabs).forEach((raw, i) => {
    if (!isProps(raw)) return say(`Tab ${i + 1} must be a mapping`);
    const t = { ...raw } as unknown as Tab;
    let id = typeof raw['id'] === 'string' ? raw['id'] : '';
    if (!isVariableName(id)) {
      say(`Tab ${i + 1} needs an id of letters, digits, and _`);
      id = idFor(id || `tab${i + 1}`, used.keys());
    } else if (!claim(id, 'a tab')) id = idFor(id, used.keys());
    used.set(id.toLowerCase(), 'a tab');
    t.id = id;
    let title = raw['title'] === undefined ? id.slice(0, 31) : raw['title'];
    const why = titleProblem(title);
    if (why) {
      say(`Tab ${id}: ${why}`);
      title = id.slice(0, 31);
    }
    let name = title as string;
    if (tabs.some((o) => sameTab(o.title, name))) {
      say(`Two tabs are titled ${name}`);
      for (let n = 2; tabs.some((o) => sameTab(o.title, name)); n++) name = `${(title as string).slice(0, 27)} ${n}`;
    }
    t.title = name;
    const where = name;
    if (raw['header'] !== undefined && typeof raw['header'] !== 'boolean') {
      say(`${where}: header is true or false`);
      delete t.header;
    }
    if (raw['from'] !== undefined) {
      const p = bindingOf(raw['from']);
      if (!p || !isProps(data) || !Object.hasOwn(data, rootOf(p)))
        note(`${where}: from must be $name of an entry in data`);
      if (!p) {
        lossy = true;
        delete t.from;
      }
      else if (raw['rows'] !== undefined) {
        say(`${where}: a tab with from has no rows of its own`);
        delete t.rows;
      }
    }
    if (raw['fields'] !== undefined) {
      const f = raw['fields'];
      if (Array.isArray(f) && f.every((x) => typeof x === 'string')) t.fields = f as string[];
      else {
        say(`${where}: fields is a list of field names`);
        delete t.fields;
      }
    }
    if (raw['freeze'] !== undefined) {
      const f = raw['freeze'];
      if (!isProps(f) || (f['rows'] !== undefined && !whole(f['rows'], 0, 100))) {
        say(`${where}: freeze is { rows: n }`);
        delete t.freeze;
      }
    }
    if (raw['columns'] !== undefined) {
      const cols = raw['columns'];
      if (!isProps(cols)) {
        say(`${where}: columns maps letters such as A to settings`);
        delete t.columns;
      } else {
        const out: Record<string, Column> = {};
        for (const [k, v] of Object.entries(cols)) {
          if (colIndex(k) === undefined || !isProps(v)) {
            say(`${where}: ${k} isn't a usable column`);
            continue;
          }
          styleProblems(v, `${where} column ${k}`, note);
          if (v['width'] !== undefined && !(typeof v['width'] === 'number' && v['width'] >= 20 && v['width'] <= 2000))
            note(`${where}: the width of ${k} is 20 to 2000 pixels`);
          if (v['type'] !== undefined && v['type'] !== 'date') note(`${where}: the only column type is date`);
          out[k.toUpperCase()] = v as Column;
        }
        t.columns = out;
      }
    }
    if (raw['styles'] !== undefined) {
      const st = raw['styles'];
      if (!Array.isArray(st)) {
        say(`${where}: styles is a list`);
        delete t.styles;
      } else
        t.styles = st.filter((s): s is Props => {
          if (!isProps(s) || typeof s['at'] !== 'string' || !parseRange(s['at'])) {
            say(`${where}: each style needs at, such as A1:C1`);
            return false;
          }
          styleProblems(s, `${where} ${s['at']}`, note);
          return true;
        }) as unknown as StyleRange[];
    }
    if (t.rows !== undefined) {
      const rows = raw['rows']!;
      if (!Array.isArray(rows)) {
        say(`${where}: rows is a list of lists`);
        delete t.rows;
      } else {
        if (rows.length > SHEET_LIMITS.height) say(`${where} has too many rows`);
        t.rows = rows.slice(0, SHEET_LIMITS.height).map((row, r) => {
          if (!Array.isArray(row)) {
            say(`${where} row ${r + 1} must be a list`);
            return [];
          }
          if (row.length > SHEET_LIMITS.width) say(`${where} has more than ${SHEET_LIMITS.width} columns`);
          cells += row.length;
          if (cells > SHEET_LIMITS.cells) return [];
          let clean = true;
          const out = (row.length > SHEET_LIMITS.width ? row.slice(0, SHEET_LIMITS.width) : row).map((v, c): Cell => {
            if (!isCell(v)) {
              say(`${where}!${addr(r, c)} must be text, a number, true, false, or null`);
              clean = false;
              return null;
            }
            if (isFormula(v)) {
              if (++formulas > SHEET_LIMITS.formulas) {
                clean = false;
                return null;
              }
              const bad = formulaProblem(v);
              if (bad) note(`${where}!${addr(r, c)}: the formula ${bad}`);
            }
            return v;
          });
          return clean && row.length <= SHEET_LIMITS.width ? (row as Cell[]) : out;
        });
      }
    }
    if (raw['widgets'] !== undefined) {
      const ws = raw['widgets'];
      if (!Array.isArray(ws)) {
        say(`${where}: widgets is a list`);
        delete t.widgets;
      } else
        t.widgets = ws.filter((w): w is Props => {
          const at = isProps(w) ? w['at'] : undefined;
          const b = isProps(w) ? asBlock(w['block']) : undefined;
          if (!isProps(w) || typeof w['id'] !== 'string' || !ITEM_ID.test(w['id']) || !b) {
            say(`${where}: each widget needs an id and a block`);
            return false;
          }
          if (!isProps(at) || typeof at['anchor'] !== 'string' || !parseAddr(at['anchor']) || !whole(at['cols'], 1, 200) || !whole(at['rows'], 1, 500)) {
            say(`${where}: widget ${w['id']} needs at: { anchor, cols, rows }`);
            return false;
          }
          if (JSON.stringify(b.props).length > 8000) {
            say(`The props of ${w['id']} are too large`);
            return false;
          }
          if (++widgets > SHEET_LIMITS.widgets) return false;
          return claim(w['id'], 'a widget');
        }).map((w) => ({ ...w, block: { ...(w['block'] as Props), ...asBlock(w['block'])! } })) as unknown as SheetWidget[];
    }
    tabs.push(t);
  });
  if (cells > SHEET_LIMITS.cells || formulas > SHEET_LIMITS.formulas || widgets > SHEET_LIMITS.widgets) lossy = true;
  if (cells > SHEET_LIMITS.cells) problems.unshift(`A workbook holds at most ${SHEET_LIMITS.cells} cells`);
  if (formulas > SHEET_LIMITS.formulas) problems.unshift(`A workbook holds at most ${SHEET_LIMITS.formulas} formulas`);
  if (widgets > SHEET_LIMITS.widgets) problems.unshift(`A workbook holds at most ${SHEET_LIMITS.widgets} widgets`);

  const sheet = { ...content, tabs } as unknown as Sheet;
  const names = own(content, 'names');
  if (names !== undefined) {
    if (!isProps(names)) {
      say('sheet.names maps names to ranges');
      delete sheet.names;
    } else {
      const out: Record<string, string> = {};
      for (const [n, v] of Object.entries(names)) {
        const why = nameProblem(n);
        const to = typeof v === 'string' ? parseTarget(v) : undefined;
        if (why) say(why);
        else if (!to?.tab || !tabs.some((t) => sameTab(t.title, to.tab!)))
          say(`The name ${n} must point at a cell or range such as ${tabs[0]?.title ?? 'Sheet1'}!B2`);
        else if (claim(n, 'a name')) put(out, n, v as string);
      }
      sheet.names = out;
    }
  }
  return { sheet, problems, lossy };
}
