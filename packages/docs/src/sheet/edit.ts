// Changes to a workbook that need no engine.
import { put } from '../json.js';
import { cleanStyle, isFormula, setCells, trim, type Cell, type Column, type Sheet, type Style, type StyleRange, type Tab } from './model.js';
import { addr, colIndex, colName, mapRefs, MAX_COL, MAX_ROW, moved, movedRange, parseAddr, parseRange, parseTarget, rangeText, renameIn, reshapeFormula, sameTab, targetText, type Range, type Reshape } from './refs.js';

export const withTab = (s: Sheet, id: string, f: (t: Tab) => Tab): Sheet => ({
  ...s,
  tabs: s.tabs.map((t) => (t.id === id ? f(t) : t)),
});

export const putCells = (s: Sheet, id: string, cells: Iterable<[number, number, Cell]>): Sheet =>
  withTab(s, id, (t) => ({ ...t, rows: setCells(t.rows, cells) }));

/** Renames a tab and every reference to it. */
export function renameTab(s: Sheet, id: string, title: string): Sheet {
  const old = s.tabs.find((t) => t.id === id)?.title;
  if (old === undefined || old === title) return s;
  const fix = (f: string): string => renameIn(f, old, title);
  const names = s.names && Object.fromEntries(Object.entries(s.names).map(([k, v]) => [k, fix(v)]));
  return {
    ...s,
    ...(names ? { names } : {}),
    tabs: s.tabs.map((t) => ({
      ...t,
      ...(t.id === id ? { title } : {}),
      ...(t.rows ? { rows: t.rows.map((r) => (r.some(isFormula) ? r.map((v) => (isFormula(v) ? fix(v) : v)) : r)) } : {}),
    })),
  };
}

/** Removes a tab, the names on it, and breaks references to it. */
export function removeTab(s: Sheet, id: string): Sheet {
  const old = s.tabs.find((t) => t.id === id)?.title;
  if (old === undefined) return s;
  const out: Sheet = {
    ...s,
    tabs: s.tabs
      .filter((t) => t.id !== id)
      .map((t) =>
        t.rows
          ? { ...t, rows: t.rows.map((r) => r.map((v) => (isFormula(v) ? mapRefs(v, (x) => (x.tab !== undefined && sameTab(x.tab, old) ? null : undefined)) : v))) }
          : t,
      ),
  };
  if (s.names) {
    const kept = Object.entries(s.names).filter(([, v]) => !sameTab(parseTarget(v)?.tab ?? '', old));
    if (kept.length) out.names = Object.fromEntries(kept);
    else delete out.names;
  }
  return out;
}

const keep = (text: string, g: Range): string => targetText(undefined, g, text.includes('$'));

/**
 * Inserts or deletes rows or columns of one tab. `formula` rewrites each
 * formula in the workbook, given the tab and place that hold it afterward.
 */
export function reshape(
  s: Sheet,
  id: string,
  how: Reshape,
  formula?: (f: string, tab: Tab, r: number, c: number) => string,
): Sheet {
  const target = s.tabs.find((t) => t.id === id);
  if (!target) return s;
  const rewrite = formula ?? ((f: string, t: Tab) => reshapeFormula(f, t.title, target.title, how));
  const fix = (t: Tab, rows: Cell[][]): Cell[][] =>
    rows.map((row, r) => (row.some(isFormula) ? row.map((v, c) => (isFormula(v) ? rewrite(v, t, r, c) : v)) : row));
  const cut = <T>(list: T[], fill: () => T): T[] => {
    if (how.at >= list.length) return list;
    const out = list.slice();
    if (how.n > 0) out.splice(how.at, 0, ...Array.from({ length: how.n }, fill));
    else out.splice(how.at, -how.n);
    return out;
  };
  const tabs = s.tabs.map((t): Tab => {
    if (t.id !== id) return t.rows ? { ...t, rows: fix(t, t.rows) } : t;
    const next: Tab = { ...t };
    if (t.rows) {
      const rows = how.axis === 'row' ? cut(t.rows, () => []) : t.rows.map((r) => cut(r, () => null));
      next.rows = trim(fix(t, rows));
    }
    if (t.styles) {
      next.styles = t.styles.flatMap((st) => {
        const g = parseRange(st.at);
        const m = g && movedRange(g, how);
        return !g ? [st] : m ? [{ ...st, at: keep(st.at, m) }] : [];
      });
      if (!next.styles.length) delete next.styles;
    }
    if (t.columns && how.axis === 'col') {
      const cols: Record<string, Column> = {};
      for (const [k, v] of Object.entries(t.columns)) {
        const c = colIndex(k);
        const m = c === undefined ? undefined : moved(c, how);
        if (m !== undefined) cols[colName(m)] = v;
      }
      next.columns = cols;
    }
    if (t.widgets)
      next.widgets = t.widgets.map((w) => {
        const p = parseAddr(w.at.anchor)!;
        const i = how.axis === 'row' ? p.r : p.c;
        const m = moved(i, how) ?? how.at;
        return { ...w, at: { ...w.at, anchor: how.axis === 'row' ? addr(m, p.c) : addr(p.r, m) } };
      });
    return next;
  });
  const out: Sheet = { ...s, tabs };
  if (s.names) {
    const names: Record<string, string> = {};
    for (const [k, v] of Object.entries(s.names)) {
      const to = parseTarget(v);
      if (!to?.tab || !sameTab(to.tab, target.title)) {
        put(names, k, v);
        continue;
      }
      const m = movedRange(to.range, how);
      if (m) put(names, k, targetText(to.tab, m));
    }
    if (Object.keys(names).length) out.names = names;
    else delete out.names;
  }
  return out;
}

/** `a` without the cells of `b`. */
function minus(a: Range, b: Range): Range[] {
  if (b.r1 < a.r0 || b.r0 > a.r1 || b.c1 < a.c0 || b.c0 > a.c1) return [a];
  const out: Range[] = [];
  if (a.r0 < b.r0) out.push({ ...a, r1: b.r0 - 1 });
  if (a.r1 > b.r1) out.push({ ...a, r0: b.r1 + 1 });
  const [r0, r1] = [Math.max(a.r0, b.r0), Math.min(a.r1, b.r1)];
  if (a.c0 < b.c0) out.push({ r0, r1, c0: a.c0, c1: b.c0 - 1 });
  if (a.c1 > b.c1) out.push({ r0, r1, c0: b.c1 + 1, c1: a.c1 });
  return out;
}

const wholeCols = (g: Range): boolean => g.r0 === 0 && g.r1 === MAX_ROW - 1;

/**
 * Sets style fields over a range. `undefined` clears a field. Whole
 * columns keep their style in `columns`.
 */
export function restyle(t: Tab, g: Range, change: { [K in keyof Style]?: Style[K] | undefined }): Tab {
  const keys = Object.keys(change) as (keyof Style)[];
  const apply = <T extends Style>(s: T, set: boolean): T => {
    const o = { ...s } as Record<string, unknown>;
    for (const k of keys) {
      if (set && change[k] !== undefined) o[k] = change[k];
      else delete o[k];
    }
    return o as T;
  };
  const out: StyleRange[] = [];
  const columns = wholeCols(g);
  for (const st of t.styles ?? []) {
    const a = parseRange(st.at);
    if (!a) continue;
    const rest = minus(a, g);
    if (rest.length === 1 && rest[0] === a) {
      out.push(st);
      continue;
    }
    const { at: _, ...fields } = st;
    for (const r of rest) out.push({ at: keep(st.at, r), ...fields });
    const left = apply(fields, false);
    if (Object.keys(left).length)
      out.push({
        at: rangeText({ r0: Math.max(a.r0, g.r0), c0: Math.max(a.c0, g.c0), r1: Math.min(a.r1, g.r1), c1: Math.min(a.c1, g.c1) }),
        ...left,
      });
  }
  const next: Tab = { ...t };
  if (columns) {
    const cols = { ...t.columns };
    for (let c = g.c0; c <= Math.min(g.c1, g.c0 + 999); c++) {
      const k = colName(c);
      const v = apply(cols[k] ?? {}, true);
      if (Object.keys(v).length) cols[k] = v;
      else delete cols[k];
    }
    if (Object.keys(cols).length) next.columns = cols;
    else delete next.columns;
  } else {
    const add: Record<string, unknown> = { ...apply({}, true) };
    // Clearing a field a column sets needs an explicit opposite.
    for (const k of keys)
      if (change[k] === undefined) {
        for (let c = g.c0; c <= Math.min(g.c1, g.c0 + 999); c++) {
          const col = cleanStyle(t.columns?.[colName(c)]);
          if (col[k] === undefined) continue;
          if (k === 'bold' || k === 'italic' || k === 'wrap') add[k] = false;
          else if (k === 'format') add[k] = 'text';
          break;
        }
      }
    if (Object.keys(add).length) {
      const at = g.c0 === 0 && g.c1 === MAX_COL - 1 ? targetText(undefined, g, false) : rangeText(g);
      const same = out.findIndex((o) => o.at === at);
      if (same >= 0 && same === out.length - 1) out[same] = { ...out[same], ...add };
      else out.push({ at, ...add });
    }
  }
  if (out.length) next.styles = out;
  else delete next.styles;
  return next;
}

export function setColumn(t: Tab, c: number, change: Partial<Record<keyof Column, unknown>>): Tab {
  const k = colName(c);
  const cols = { ...t.columns };
  const v = { ...cols[k], ...change } as Record<string, unknown>;
  for (const f of Object.keys(v)) if (v[f] === undefined) delete v[f];
  if (Object.keys(v).length) cols[k] = v as Column;
  else delete cols[k];
  const next: Tab = { ...t, columns: cols };
  if (!Object.keys(cols).length) delete next.columns;
  return next;
}
