// Three-way merging and review of workbooks.
import type { Conflict } from '../conflict.js';
import { equal, isProps, own, put, type Json, type Props } from '../json.js';
import { order } from '../review/data.js';
import { draft } from '../review/text.js';
import type { Draft } from '../review/types.js';
import { keyConflict } from '../typed/declared.js';
import { copy } from '../typed/model.js';
import { writeYaml } from '../yaml.js';
import { cellAt, setCells, trim, widthOf, type Cell, type Sheet, type Tab } from './model.js';
import { addr, colName } from './refs.js';

type Step = (string | number)[];
const J = (v: unknown): Json => v as Json;
const P = (v: unknown): Props => v as Props;
const same = (a: unknown, b: unknown): boolean => a === b || equal(J(a), J(b));
const rowsOf = (t: Tab): Cell[][] => trim(t.rows ?? []);
const sig = (r: readonly Cell[]): string => JSON.stringify(r);

function columnsOf(rows: Cell[][]): string[] {
  const w = widthOf(rows);
  return Array.from({ length: w }, (_, c) => sig(trim([rows.map((r) => r[c] ?? null)])[0] ?? []));
}

/**
 * Whether `next` inserted, deleted, or moved lines of `base` rather than
 * editing cells in place.
 */
function shifted(base: string[], next: string[]): boolean {
  let i = 0;
  while (i < base.length && i < next.length && base[i] === next[i]) i++;
  if (i === base.length) return false;
  const was = new Map<string, number>();
  for (let k = i; k < base.length; k++) if (base[k] !== '[]' && !was.has(base[k]!)) was.set(base[k]!, k);
  for (let k = i; k < next.length; k++) {
    const at = was.get(next[k]!);
    if (at !== undefined && at !== k && next[k] !== base[k]) return true;
  }
  return false;
}

export function reshaped(base: Cell[][], next: Cell[][]): boolean {
  if (base === next) return false;
  const [a, b] = [base.map(sig), next.map(sig)];
  if (shifted(a, b)) return true;
  // Columns are compared over the rows both have.
  const n = Math.min(base.length, next.length);
  return shifted(columnsOf(base.slice(0, n)), columnsOf(next.slice(0, n)));
}

function value(b: Json | undefined, m: Json | undefined, t: Json | undefined, path: Step, out: Conflict[], deep = true): Json | undefined {
  if (equal(m, t) || equal(b, t)) return m;
  if (equal(b, m)) return t;
  if (deep && isProps(m) && isProps(t) && (b === undefined || isProps(b))) {
    const base = b ?? {};
    const res: Props = {};
    for (const k of order(Object.keys(m), Object.keys(t))) {
      const v = value(own(base, k), own(m, k), own(t, k), [...path, k], out, path.length < 5);
      if (v !== undefined) put(res, k, v);
    }
    return res;
  }
  out.push(keyConflict(path, b, m, t));
  return m;
}

function keyed<T extends { id: string }>(
  b: T[],
  m: T[],
  t: T[],
  path: Step,
  out: Conflict[],
  each: (b: T | undefined, m: T, t: T, path: Step) => T,
): T[] {
  const map = (l: T[]): Map<string, T> => new Map(l.map((x) => [x.id, x]));
  const [kb, km, kt] = [map(b), map(m), map(t)];
  if (same(m, t) || same(b, t)) return m;
  if (same(b, m)) return t;
  const clash = (): T[] => {
    out.push(keyConflict(path, J(b), J(m), J(t)));
    return m;
  };
  const common = (x: Map<string, T>): string => [...x.keys()].filter((k) => kb.has(k) && km.has(k) && kt.has(k)).join('\n');
  const [ob, om, ot] = [common(kb), common(km), common(kt)];
  if (ob !== om && ob !== ot && om !== ot) return clash();
  const ids = ob !== ot ? order([...kt.keys()], [...km.keys()]) : order([...km.keys()], [...kt.keys()]);
  const res: T[] = [];
  for (const id of ids) {
    const [x, y, z] = [kb.get(id), km.get(id), kt.get(id)];
    if (x && (!y || !z)) {
      if (!same(y ?? z, x)) return clash();
      continue;
    }
    if (!y || !z) res.push((y ?? z)!);
    else res.push(same(y, z) || same(x, z) ? y : same(x, y) ? z : each(x, y, z, [...path, res.length]));
  }
  return res;
}

function mergeRows(b: Cell[][], m: Cell[][], t: Cell[][], path: Step, out: Conflict[]): Cell[][] {
  const n = b.length;
  const [am, at] = [m.slice(n), t.slice(n)];
  const shared = same(am, at) || !am.length || !at.length;
  const height = shared ? Math.max(m.length, t.length) : n;
  const rows: Cell[][] = [];
  for (let r = 0; r < height; r++) {
    const w = Math.max(b[r]?.length ?? 0, m[r]?.length ?? 0, t[r]?.length ?? 0);
    const row: Cell[] = [];
    for (let c = 0; c < w; c++) {
      const [x, y, z] = [cellAt(b, r, c), cellAt(m, r, c), cellAt(t, r, c)];
      if (y === z || x === z) row.push(y);
      else if (x === y) row.push(z);
      else {
        out.push(keyConflict([...path, r, c], x, y, z));
        row.push(y);
      }
    }
    rows.push(row);
  }
  // Keep the slots conflicts point at.
  const pad = (list: Cell[][]): Cell[][] => {
    const res = trim(list);
    for (const k of out) {
      const p = k.key!.split('/');
      const [r, c] = [Number(p.at(-2)), Number(p.at(-1))];
      if (!k.key!.startsWith(`/${path.join('/')}/`)) continue;
      while (res.length <= r) res.push([]);
      while (res[r]!.length <= c) res[r]!.push(null);
    }
    return res;
  };
  return pad(shared ? rows : [...rows, ...at, ...am]);
}

function mergeTab(b: Tab | undefined, m: Tab, t: Tab, path: Step, out: Conflict[]): Tab {
  const clash = (): Tab => {
    out.push(keyConflict(path, b && J(b), J(m), J(t)));
    return m;
  };
  if (!b) return clash();
  const [rb, rm, rt] = [rowsOf(b), rowsOf(m), rowsOf(t)];
  const both = !same(rm, rt) && !same(rb, rm) && !same(rb, rt);
  if (reshaped(rb, rm) || reshaped(rb, rt)) return clash();
  if ((m.from !== undefined || t.from !== undefined) && b.from === undefined) return clash();
  const res: Props = {};
  for (const k of order(Object.keys(m), Object.keys(t))) {
    const [x, y, z] = [own(P(b), k), own(P(m), k), own(P(t), k)];
    let v: Json | undefined;
    if (k === 'rows') v = both ? mergeRows(rb, rm, rt, [...path, k], out) : same(rb, rm) ? z : y;
    else if (k === 'widgets' && (y === undefined || Array.isArray(y)) && (z === undefined || Array.isArray(z))) {
      const w = keyed(b.widgets ?? [], m.widgets ?? [], t.widgets ?? [], [...path, k], out, (p, q, r, at) => value(J(p), J(q), J(r), at, out) as never);
      v = w.length || y !== undefined ? J(w) : undefined;
    } else v = value(x, y, z, [...path, k], out, k === 'columns' || k === 'freeze');
    if (v !== undefined) put(res, k, v);
  }
  return res as unknown as Tab;
}

export function mergeSheets(b: Sheet, m: Sheet, t: Sheet, out: Conflict[]): Sheet {
  const res: Props = {};
  for (const k of order(Object.keys(m), Object.keys(t))) {
    const v =
      k === 'tabs'
        ? J(keyed(b.tabs, m.tabs, t.tabs, ['sheet', 'tabs'], out, (p, q, r, at) => mergeTab(p, q, r, at, out)))
        : value(own(P(b), k), own(P(m), k), own(P(t), k), ['sheet', k], out);
    if (v !== undefined) put(res, k, v);
  }
  return res as unknown as Sheet;
}

// ---- Review ----

export interface Change {
  d: Draft;
  undo: (s: Sheet) => void;
}

const text = (v: Cell): string => (v === null ? '' : String(v));
const line = (r: readonly Cell[]): string => r.map(text).join(' | ');
const shown = (v: unknown): string => (v === undefined ? '' : typeof v === 'string' ? v : writeYaml(v).trimEnd());
const brief = (rows: Cell[][]): string =>
  rows.slice(0, 20).map(line).join('\n') + (rows.length > 20 ? `\n… ${rows.length - 20} more rows` : '');
const kindOf = (a: unknown, b: unknown): Draft['kind'] => (a === undefined || a === null ? 'add' : b === undefined || b === null ? 'del' : 'edit');
const verbOf = (k: Draft['kind']): string => (k === 'add' ? 'Added' : k === 'del' ? 'Removed' : 'Edited');

const FIELD: Record<string, string> = { title: 'name', styles: 'formatting', columns: 'columns', widgets: 'widgets', freeze: 'frozen rows', from: 'data source', fields: 'fields', header: 'header setting' };

function diffRows(a: Tab, b: Tab, out: Change[]): void {
  const [x, y] = [rowsOf(a), rowsOf(b)];
  if (same(x, y)) return;
  const tab = (s: Sheet): Tab | undefined => s.tabs.find((t) => t.id === b.id);
  const whole = (verb: string, noun: string, count: number, kind: Draft['kind']): void => {
    out.push({
      d: draft({ verb, noun, count, place: b.title }, { kind, scope: 'element', at: b.id, section: b.title, before: brief(x), after: brief(y) }),
      undo: (s) => {
        const t = tab(s);
        if (t) t.rows = copy(x);
      },
    });
  };
  if (reshaped(x, y)) {
    const [dr, dc] = [y.length - x.length, widthOf(y) - widthOf(x)];
    const d = dr || dc;
    if (d) return whole(d > 0 ? 'Added' : 'Removed', dr ? 'row' : 'column', Math.abs(d), d > 0 ? 'add' : 'del');
    return whole('Rearranged', 'row', y.length, 'edit');
  }
  const cells: [number, number][] = [];
  for (let r = 0; r < x.length; r++) {
    const w = Math.max(x[r]!.length, y[r]?.length ?? 0);
    for (let c = 0; c < w; c++) if (cellAt(x, r, c) !== cellAt(y, r, c)) cells.push([r, c]);
  }
  if (cells.length > 40) return whole('Edited', 'cell', cells.length, 'edit');
  const back = (list: [number, number, Cell][]) => (s: Sheet): void => {
    const t = tab(s);
    if (t) t.rows = setCells(t.rows, list);
  };
  for (const [r, c] of cells) {
    const [p, q] = [cellAt(x, r, c), cellAt(y, r, c)];
    const k = kindOf(p, q);
    const head = b.header !== false && r > 0 ? text(cellAt(y, 0, c)) : '';
    const label = c > 0 ? text(cellAt(y, r, 0) ?? cellAt(x, r, 0)) : '';
    const name = head && label && !head.startsWith('=') && !label.startsWith('=') ? `${head} of ${label}`.slice(0, 60) : `${b.title} ${addr(r, c)}`;
    out.push({
      d: draft({ verb: k === 'add' ? 'Filled in' : k === 'del' ? 'Cleared' : 'Changed', name, many: 'cell', place: b.title }, { kind: k, scope: 'element', at: `${b.id}!${addr(r, c)}`, section: b.title, before: text(p), after: text(q) }),
      undo: back([[r, c, p]]),
    });
  }
  if (y.length > x.length) {
    const added = y.slice(x.length);
    out.push({
      d: draft({ verb: 'Added', noun: 'row', count: added.length, place: b.title }, { kind: 'add', scope: 'element', at: `${b.id}!A${x.length + 1}:${colName(Math.max(0, widthOf(added) - 1))}${y.length}`, section: b.title, before: '', after: brief(added) }),
      undo: (s) => {
        const t = tab(s);
        if (t) t.rows = trim((t.rows ?? []).slice(0, x.length));
      },
    });
  }
}

export function diffSheets(a: Sheet, b: Sheet, where: string): Change[] {
  const out: Change[] = [];
  for (const k of order(Object.keys(b), Object.keys(a))) {
    const [x, y] = [own(P(a), k), own(P(b), k)];
    if (k === 'tabs' || equal(x, y)) continue;
    const kind = kindOf(x, y);
    out.push({
      d: draft({ verb: verbOf(kind), name: k, many: 'setting' }, { kind, scope: 'key', at: `/sheet/${k}`, before: shown(x), after: shown(y) }),
      undo: (s) => {
        if (x === undefined) delete P(s)[k];
        else put(P(s), k, x);
      },
    });
  }
  const [ka, kb] = [new Map(a.tabs.map((t) => [t.id, t])), new Map(b.tabs.map((t) => [t.id, t]))];
  for (const id of order([...kb.keys()], [...ka.keys()])) {
    const [x, y] = [ka.get(id), kb.get(id)];
    if (!x || !y) {
      const t = (x ?? y)!;
      const kind = kindOf(x, y);
      const body = brief(rowsOf(t)) || shown(t);
      out.push({
        d: draft({ verb: verbOf(kind), name: `tab ${t.title}`, place: where, many: 'tab' }, { kind, scope: 'element', at: id, before: x ? body : '', after: y ? body : '' }),
        undo: (s) => {
          if (!x) s.tabs = s.tabs.filter((o) => o.id !== id);
          else s.tabs.splice(Math.min(a.tabs.indexOf(x), s.tabs.length), 0, copy(J(x)) as unknown as Tab);
        },
      });
      continue;
    }
    if (same(x, y)) continue;
    for (const k of order(Object.keys(y), Object.keys(x))) {
      const [p, q] = [own(P(x), k), own(P(y), k)];
      if (k === 'rows' || equal(p, q)) continue;
      const kind = kindOf(p, q);
      out.push({
        d: draft({ verb: 'Changed', name: `the ${FIELD[k] ?? k} of ${y.title}`, many: 'setting' }, { kind, scope: 'element', at: id, section: y.title, before: shown(p), after: shown(q) }),
        undo: (s) => {
          const t = s.tabs.find((o) => o.id === id);
          if (!t) return;
          if (p === undefined) delete P(t)[k];
          else put(P(t), k, copy(p));
        },
      });
    }
    diffRows(x, y, out);
  }
  const kept = (m: Map<string, Tab>): string[] => [...m.keys()].filter((i) => ka.has(i) && kb.has(i));
  const [oa, ob] = [kept(ka), kept(kb)];
  if (oa.join() !== ob.join())
    out.push({
      d: draft({ verb: 'Reordered', name: 'tabs', place: where }, { kind: 'move', scope: 'element', before: oa.join('\n'), after: ob.join('\n') }),
      undo: (s) => {
        const rank = new Map(oa.map((id, i) => [id, i]));
        const moved = s.tabs.filter((t) => rank.has(t.id)).sort((p, q) => rank.get(p.id)! - rank.get(q.id)!);
        let n = 0;
        s.tabs = s.tabs.map((t) => (rank.has(t.id) ? moved[n++]! : t));
      },
    });
  return out;
}
