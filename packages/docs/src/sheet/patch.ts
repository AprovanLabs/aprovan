// Applies a `Patch` to a workbook.
import { DocError, isProps, put, type Json, type Props } from '../json.js';
import { fail } from '../typed/model.js';
import type { Patch } from '../typed/types.js';
import { putCells, removeTab, renameTab, withTab } from './edit.js';
import { isCell, isFormula, readSheet, SHEET_LIMITS, trim, widthOf, type Cell, type Sheet, type Tab } from './model.js';
import { area, formulaProblem, parseRange, parseTarget, sameTab, targetText, type Range } from './refs.js';

const missing = (id: string): never => {
  throw new DocError('not-found', `There is no ${id} in this sheet`);
};

function cell(v: Json | undefined, where: string): Cell {
  if (!isCell(v)) return fail(`${where} must be text, a number, true, false, or null`);
  if (isFormula(v)) {
    const why = formulaProblem(v);
    if (why) fail(`${where}: the formula ${why}`);
  }
  return v === '' ? null : v;
}

function rowsIn(v: Json | undefined, what: string): Cell[][] {
  if (!Array.isArray(v)) return fail(`${what} is a list of rows`);
  return v.map((r) => (Array.isArray(r) ? r.map((c) => cell(c, what)) : fail(`${what} is a list of rows`)));
}

const tabOf = (s: Sheet, id: string): Tab | undefined =>
  s.tabs.find((t) => t.id === id) ?? s.tabs.find((t) => sameTab(t.id, id));

const nameOf = (s: Sheet, id: string): string | undefined => {
  const all = Object.keys(s.names ?? {});
  return all.find((n) => n === id) ?? all.find((n) => sameTab(n, id));
};

const holder = (s: Sheet, id: string): Tab | undefined =>
  s.tabs.find((t) => t.widgets?.some((w) => w.id === id));

interface Spot {
  tab: Tab;
  range: Range;
  one: boolean;
}

function spotOf(s: Sheet, id: string): Spot | undefined {
  const bang = id.indexOf('!');
  if (bang >= 0) {
    const tab = tabOf(s, id.slice(0, bang)) ?? missing(id.slice(0, bang));
    const text = id.slice(bang + 1);
    const range = parseRange(text) ?? fail(`${text} isn't a cell or range such as C2 or A1:C9`);
    return { tab, range, one: !text.includes(':') };
  }
  const n = tabOf(s, id) ? undefined : nameOf(s, id);
  if (n === undefined) return undefined;
  const text = s.names![n]!;
  const to = parseTarget(text)!;
  const tab = s.tabs.find((t) => sameTab(t.title, to.tab!))!;
  return { tab, range: to.range, one: !text.includes(':') };
}

function own(t: Tab): Tab {
  if (t.from !== undefined) throw new DocError('read-only', `${t.title} shows ${t.from} and has no cells of its own`);
  return t;
}

function fits(r: number, c: number): void {
  if (r >= SHEET_LIMITS.height || c >= SHEET_LIMITS.width) fail('That cell is too far out');
}

function clear(s: Sheet, { tab, range: g }: Spot): Sheet {
  const rows = own(tab).rows ?? [];
  const out: [number, number, Cell][] = [];
  for (let r = g.r0; r <= Math.min(g.r1, rows.length - 1); r++)
    for (let c = g.c0; c <= Math.min(g.c1, rows[r]!.length - 1); c++) out.push([r, c, null]);
  return putCells(s, tab.id, out);
}

function fill(s: Sheet, id: string, { tab, range: g, one }: Spot, f: Props): Sheet {
  own(tab);
  for (const k of Object.keys(f)) if (k !== 'value' && k !== 'rows') fail(`${id} takes value or rows`);
  if (Object.hasOwn(f, 'value')) {
    const v = cell(f['value'], id);
    if (v === null) return clear(s, { tab, range: g, one });
    fits(g.r1, g.c1);
    if (area(g) > SHEET_LIMITS.cells) fail(`${id} covers too many cells`);
    const out: [number, number, Cell][] = [];
    for (let r = g.r0; r <= g.r1; r++) for (let c = g.c0; c <= g.c1; c++) out.push([r, c, v]);
    return putCells(s, tab.id, out);
  }
  if (!Object.hasOwn(f, 'rows')) return fail(`${id} needs a value or rows`);
  const rows = rowsIn(f['rows'], `${id} rows`);
  if (!one && (rows.length > g.r1 - g.r0 + 1 || widthOf(rows) > g.c1 - g.c0 + 1))
    fail(`Those rows don't fit in ${id}`);
  const out: [number, number, Cell][] = [];
  rows.forEach((row, r) =>
    row.forEach((v, c) => {
      fits(g.r0 + r, g.c0 + c);
      out.push([g.r0 + r, g.c0 + c, v]);
    }),
  );
  return putCells(one ? s : clear(s, { tab, range: g, one }), tab.id, out);
}

function setName(s: Sheet, n: string, v: Json | undefined): Sheet {
  const to = typeof v === 'string' ? parseTarget(v) : undefined;
  const tab = to?.tab === undefined ? undefined : s.tabs.find((t) => sameTab(t.title, to.tab!) || t.id === to.tab);
  if (!to || !tab) return fail(`${n} needs ref, such as ${s.tabs[0]?.title ?? 'Sheet1'}!B2`);
  const names = { ...s.names };
  put(names, n, targetText(tab.title, to.range));
  return { ...s, names };
}

function dropName(s: Sheet, n: string): Sheet {
  const names = { ...s.names };
  delete names[n];
  const out: Sheet = { ...s, names };
  if (!Object.keys(names).length) delete out.names;
  return out;
}

function fields<T extends object>(o: T, f: Props): T {
  const out = { ...o } as Props;
  for (const [k, v] of Object.entries(f))
    if (v === null) delete out[k];
    else put(out, k, v);
  return out as unknown as T;
}

function setOne(s: Sheet, e: Json): Sheet {
  if (!isProps(e) || typeof e['id'] !== 'string' || !e['id']) return fail('Each entry of set needs an id');
  const { id, ...f } = e as { id: string } & Props;
  const tab = tabOf(s, id);
  if (!tab) {
    const at = holder(s, id);
    if (at) {
      for (const k of Object.keys(f)) if (k !== 'at' && k !== 'block') fail(`The widget ${id} takes at and block`);
      return withTab(s, at.id, (t) => ({
        ...t,
        widgets: t.widgets!.map((w) =>
          w.id !== id ? w : fields(w, isProps(f['at']) ? { ...f, at: { ...w.at, ...f['at'] } } : f),
        ),
      }));
    }
    const n = nameOf(s, id);
    if (Object.hasOwn(f, 'ref') && !id.includes('!')) return setName(s, n ?? id, f['ref']);
    const spot = spotOf(s, id);
    if (spot) return fill(s, id, spot, f);
    if (Object.hasOwn(f, 'block') || Object.hasOwn(f, 'at')) {
      const { in: into, ...w } = f;
      const home = typeof into === 'string' ? (tabOf(s, into) ?? missing(into)) : s.tabs.length === 1 ? s.tabs[0]! : fail(`Say which tab ${id} goes on with in: <tab id>`);
      return withTab(s, home.id, (t) => ({ ...t, widgets: [...(t.widgets ?? []), fields({ id }, w) as never] }));
    }
    if (Object.hasOwn(f, 'value')) missing(id);
  }
  const { append, ...rest } = f;
  let next = s;
  const key = tab?.id ?? id;
  if (!tab) next = { ...s, tabs: [...s.tabs, { id, title: id.slice(0, 31) }] };
  if (typeof rest['title'] === 'string') next = renameTab(next, key, rest['title']);
  if (rest['rows'] !== undefined && rest['rows'] !== null) rest['rows'] = rowsIn(rest['rows'], `${id} rows`);
  return withTab(next, key, (t) => {
    const out = fields(t, rest);
    if (append === undefined) return out;
    own(out);
    const rows = [...trim(out.rows ?? []), ...rowsIn(append, `${id} append`)];
    fits(rows.length - 1, widthOf(rows) - 1);
    return { ...out, rows: trim(rows) };
  });
}

function removeOne(s: Sheet, raw: Json): Sheet {
  const id = String(raw);
  const tab = tabOf(s, id);
  if (tab) return removeTab(s, tab.id);
  const at = holder(s, id);
  if (at)
    return withTab(s, at.id, (t) => {
      const out = { ...t, widgets: t.widgets!.filter((w) => w.id !== id) };
      if (!out.widgets.length) delete (out as Partial<Tab>).widgets;
      return out;
    });
  const n = nameOf(s, id);
  if (n !== undefined) return dropName(s, n);
  return clear(s, spotOf(s, id) ?? missing(id));
}

/** Checks a changed workbook and returns it as read. */
export function checked(before: Sheet, after: Sheet, meta: Props): Sheet {
  const was = new Set(readSheet(before as unknown as Props, meta).problems);
  const now = readSheet(after as unknown as Props, meta);
  const why = now.problems.find((p) => !was.has(p));
  if (why) fail(why);
  if (now.lossy) fail(now.problems[0] ?? 'That change leaves the sheet unreadable');
  return now.sheet;
}

export function patchSheet(s: Sheet, p: Patch, meta: Props): Sheet {
  if (!isProps(p)) fail('A patch is { set, remove }');
  const set = p.set ?? [];
  const remove = p.remove ?? [];
  if (!Array.isArray(set) || !Array.isArray(remove)) fail('set and remove are lists');
  let next = s;
  for (const id of remove) next = removeOne(next, id);
  for (const e of set) next = setOne(next, e);
  return checked(s, next, meta);
}
