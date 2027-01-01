import { AlignCenter, AlignLeft, AlignRight, Baseline, Blocks, Bold, ChevronDown, Database, Ellipsis, Italic, PaintBucket, Plus, Redo2, Sigma, Tag, Undo2, WrapText, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { kindOf, nameOf } from '../files.js';
import { importedFile } from '../pack/manifest.js';
import { widgetOf, type WidgetDef } from '../widgetdef/index.js';
import type { Version } from '../host.js';
import { isProps, type Json, type Props } from '../json.js';
import type { Block } from '../parse.js';
import * as S from '../sheet/index.js';
import type { Pos, Range, Sheet, SheetWidget, Spot, Style, Tab } from '../sheet/index.js';
import type { CalcClient, Shown } from '../sheetcalc/index.js';
import { readCsv, writeCsv } from '../sheetcalc/csv.js';
import { readFile, rootOfFile } from '../typed/index.js';
import { typedStem } from '../typed/names.js';
import type { TypedFile } from '../typed/types.js';
import { messageOf, useDocs } from '../view/context.js';
import { usePicker } from '../view/picker.js';
import { FileScope } from '../view/placement.js';
import { knows } from '../view/render.js';
import { Opening, SaveNotice, SaveStatus, useSaver } from '../view/saving.js';
import { useScope } from '../view/scope.js';
import { writerOf, type Writer } from '../writer.js';
import { writeRoot } from '../sheet/write.js';
import { dataOnly, Derived, inputsOf, useCalc } from './calc.js';
import { hasEngine, openCalc } from './config.js';
import { Ask, blockFor, EditWidget, FromData, Insert, Names, startInputs, type Kind } from './dialogs.js';
import { Float } from './float.js';
import { COL, Grid, layoutOf, ROW, rangeOf, type Editing, type Sel } from './grid.js';
import * as O from './ops.js';
import type { SheetEditorProps } from './types.js';
import { download, Menu, Tool, type Item } from './ui.js';

const FORMATS: [string | undefined, string, string][] = [
  [undefined, 'Automatic', '1234.5'],
  ['number', 'Number', '1,234.50'],
  ['integer', 'Whole number', '1,235'],
  ['usd', 'Currency', '$1,234.50'],
  ['percent', 'Percent', '12.5%'],
  ['ratio', 'Ratio', '2.5×'],
  ['0.00', 'Two decimals', '1234.50'],
  ['mmm d, yyyy', 'Date', 'Jan 5, 2027'],
  ['text', 'Plain text', ''],
];
const INKS = ['#18181b', '#71717a', '#be123c', '#c2410c', '#a16207', '#15803d', '#0f766e', '#1d4ed8', '#7e22ce'];
const FILLS = ['#f4f4f5', '#e4e4e7', '#ffe4e6', '#ffedd5', '#fef9c3', '#dcfce7', '#ccfbf1', '#dbeafe', '#f3e8ff'];
const MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/u.test(navigator.platform);
const MOD = MAC ? '⌘' : 'Ctrl+';
const HOME: Sel = { a: { r: 0, c: 0 }, b: { r: 0, c: 0 } };
const selOf = (g: Range): Sel => ({ a: { r: g.r0, c: g.c0 }, b: { r: g.r1, c: g.c1 } });
const EMPTY: Tab = { id: '', title: '' };

interface Snap {
  sheet: Sheet;
  meta: Props;
}

export function Editor(props: SheetEditorProps): ReactNode {
  return (
    <Opening path={props.path} version={props.version} wait={<div className="sheet-wait docs-mut">Loading…</div>}>
      {(id, opened, stale) => <Open key={id} {...props} id={id} opened={opened} stale={stale} />}
    </Opening>
  );
}

function Open(props: SheetEditorProps & { id: string; opened: Version; stale: string }): ReactNode {
  const { path, id, opened, stale } = props;
  const docs = useDocs();
  const { saver, state } = useSaver(id, opened, stale, props);
  const load = (text: string): { f: TypedFile; snap: Snap; lossy: boolean } => {
    const f = readFile(saver.path, text)!;
    const r = S.sheetOf(f);
    return { f, snap: { sheet: r.sheet, meta: f.meta }, lossy: r.lossy };
  };
  const [now, setNow] = useState(() => load(saver.text));
  const cur = useRef(now);
  const past = useRef<Snap[]>([]);
  const future = useRef<Snap[]>([]);
  const [touched, setTouched] = useState(false);
  const [note, setNote] = useState<{ text: string; bad?: boolean }>();
  const say = useCallback((text: string, bad = false) => setNote({ text, bad }), []);
  useEffect(() => {
    if (!note || note.bad) return;
    const t = setTimeout(() => setNote(undefined), 6000);
    return () => clearTimeout(t);
  }, [note]);

  const show = (n: typeof now): void => {
    cur.current = n;
    setNow(n);
  };
  saver.onShow = (text, merged) => {
    const n = load(text);
    if (merged) past.current = [...past.current.slice(-99), cur.current.snap];
    else past.current = [];
    future.current = [];
    show(n);
  };

  const store = (snap: Snap): void => {
    const f = cur.current.f;
    const root: Props = { ...snap.meta, sheet: snap.sheet as unknown as Json };
    const text = writeRoot(root, f.encoding, saver.text, rootOfFile(f));
    if (text.length > S.SHEET_LIMITS.bytes && text.length > saver.text.length) throw new Error('A workbook holds at most 1 MB');
    saver.edit(text);
    setTouched(true);
    show({ f: { ...f, source: text, meta: snap.meta, content: root['sheet'] as Props }, snap, lossy: false });
  };

  const writable = !props.readOnly && opened.writable !== false && docs.get(path)?.writable !== false && Boolean(docs.host.files.write) && !now.f.readOnly && !now.lossy;

  /** Applies a change. Returns why it was refused. */
  const apply = useCallback((fn: (s: Sheet) => Sheet, meta?: Props): string | undefined => {
    const before = cur.current.snap;
    try {
      const m = meta ?? before.meta;
      const next = fn(before.sheet);
      if (next === before.sheet && m === before.meta) return undefined;
      S.checkSheet(before.sheet, next, m);
      store({ sheet: next, meta: m });
      past.current = [...past.current.slice(-99), before];
      future.current = [];
      return undefined;
    } catch (e) {
      return messageOf(e);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const change = useCallback((fn: (s: Sheet) => Sheet, meta?: Props): boolean => {
    const why = apply(fn, meta);
    if (why) say(why, true);
    return !why;
  }, [apply, say]);
  const travel = (from: typeof past, to: typeof past): void => {
    const s = from.current.pop();
    if (!s) return;
    to.current.push(cur.current.snap);
    store(s);
  };

  const client = useRef<Promise<CalcClient | undefined> | undefined>(undefined);
  const calc = useCallback(() => (client.current ??= openCalc()), []);
  useEffect(() => () => {
    void client.current?.then((c) => c?.close());
    client.current = undefined;
  }, []);

  const writer = useMemo<Writer | false>(() => (writable ? writerOf(saver) : false), [writable, saver]);
  const declared = now.snap.meta['data'];
  const whole = isProps(declared) && Object.values(declared).some((v) => typeof v === 'string' && v.trim().startsWith('#'));
  const metaKey = whole ? now.f.source : JSON.stringify([declared, now.snap.meta['state'], now.snap.meta['import']]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const wanted = useMemo(() => dataOnly(now.f), [metaKey]);
  // Hosts may evaluate the saved file, so changed data waits for the save.
  const [source, setSource] = useState(wanted);
  useEffect(() => {
    if (wanted === source) return;
    let on = true;
    void saver.flush().finally(() => on && setSource(wanted));
    return () => void (on = false);
  }, [wanted, source, saver]);

  const read = now.lossy ? S.sheetOf(now.f) : undefined;
  const problems = [...now.f.problems.map((p) => p.message), ...(read?.lossy ? [`Fix this in the source to edit here: ${read.problems[0] ?? 'part of the sheet is unreadable'}`] : [])];
  const status = <SaveStatus state={state} touched={touched} />;
  return (
    <div className="docs docs-col sheet-editor">
      <SaveNotice saver={saver} state={state} what="sheet" />
      {problems.map((p) => (
        <div key={p} className="docs-notice sheet-notice" role="alert">{p}</div>
      ))}
      {note && (
        <div className={`sheet-note${note.bad ? ' bad' : ''}`} role={note.bad ? 'alert' : 'status'}>
          <span className="docs-grow">{note.text}</span>
          <button type="button" aria-label="Dismiss" onClick={() => setNote(undefined)}><X size={14} /></button>
        </div>
      )}
      <FileScope path={path} source={source} writer={writer} editing={writable}>
        <Book
          {...props}
          file={now.f}
          sheet={now.snap.sheet}
          writable={writable}
          apply={apply}
          change={change}
          undo={() => travel(past, future)}
          redo={() => travel(future, past)}
          canUndo={past.current.length > 0}
          canRedo={future.current.length > 0}
          calc={calc}
          say={say}
          latest={() => cur.current.snap.sheet}
          status={props.status ? createPortal(status, props.status) : props.status === null ? null : status}
        />
      </FileScope>
    </div>
  );
}

interface BookProps extends Omit<SheetEditorProps, 'status'> {
  file: TypedFile;
  sheet: Sheet;
  writable: boolean;
  apply(fn: (s: Sheet) => Sheet, meta?: Props): string | undefined;
  change(fn: (s: Sheet) => Sheet, meta?: Props): boolean;
  undo(): void;
  redo(): void;
  canUndo: boolean;
  canRedo: boolean;
  calc(): Promise<CalcClient | undefined>;
  say(text: string, bad?: boolean): void;
  latest(): Sheet;
  status: ReactNode;
}

function Book(p: BookProps): ReactNode {
  const { sheet, writable, change, apply, say, file } = p;
  const scope = useScope();
  const docs = scope.docs;
  const inputs = inputsOf(scope);
  const waiting = Boolean(scope.data?.waiting) && sheet.tabs.some((t) => t.from !== undefined);
  const { computed, busy, first, error } = useCalc(sheet, inputs, { client: p.calc, live: true, wait: waiting });

  const start = useMemo(() => {
    if (!p.focus) return undefined;
    const holder = sheet.tabs.find((t) => t.widgets?.some((w) => w.id === p.focus));
    if (holder) {
      const at = S.parseAddr(holder.widgets!.find((w) => w.id === p.focus)!.at.anchor)!;
      return { id: holder.id, sel: { a: at, b: at } };
    }
    const at = S.placeOf(S.direct(sheet), p.focus);
    if (!at) return undefined;
    return { id: at.grid.id, sel: at.grid.id === p.focus ? HOME : selOf(at.range) };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [p.focus]);
  const [tabId, setTabId] = useState(start?.id ?? sheet.tabs[0]?.id ?? '');
  const [sels, setSels] = useState<Record<string, Sel>>(start ? { [start.id]: start.sel } : {});
  useEffect(() => {
    if (!start) return;
    setTabId(start.id);
    setSels((s) => ({ ...s, [start.id]: start.sel }));
  }, [start]);
  const tab = sheet.tabs.find((t) => t.id === tabId) ?? sheet.tabs[0] ?? EMPTY;
  const grid: Shown = computed.grids.find((g) => g.id === tab.id) ?? { id: tab.id, title: tab.title, header: tab.header !== false, values: [] };
  const sel = sels[tab.id] ?? HOME;
  const g = rangeOf(sel);
  const setSel = (s: Sel): void => setSels((all) => ({ ...all, [tab.id]: s }));
  const editable = writable && tab.from === undefined && tab !== EMPTY;

  const [edit, setEdit] = useState<Editing>();
  const [menu, setMenu] = useState<{ x: number; y: number; items: Item[] }>();
  const [dialog, setDialog] = useState<ReactNode>();
  const [renaming, setRenaming] = useState<string>();
  const [working, setWorking] = useState(false);
  const clip = useRef<O.Clip | undefined>(undefined);
  const [, bump] = useState(0);
  const focusRef = useRef<(() => void) | undefined>(undefined);
  const picker = useRef<HTMLInputElement>(null);
  const [pick, pickUi] = usePicker();
  const refocus = (): void => void setTimeout(() => focusRef.current?.(), 0);

  const st = useMemo(() => S.styler(tab), [tab.columns, tab.styles]); // eslint-disable-line react-hooks/exhaustive-deps
  const used = useMemo(() => ({ h: Math.max(grid.values.length, tab.rows?.length ?? 0), w: Math.max(S.widthOf(grid.values), S.widthOf(tab.rows)) }), [grid.values, tab.rows]);
  const reach = (tab.widgets ?? []).reduce((m, w) => {
    const a = S.parseAddr(w.at.anchor) ?? { r: 0, c: 0 };
    return { h: Math.max(m.h, a.r + w.at.rows), w: Math.max(m.w, a.c + w.at.cols) };
  }, used);
  const H = Math.min(S.SHEET_LIMITS.height, Math.max(100, Math.ceil((Math.max(reach.h, g.r1 + 1) + 40) / 50) * 50));
  const W = Math.min(S.SHEET_LIMITS.width, Math.max(26, Math.ceil((Math.max(reach.w, g.c1 + 1) + 6) / 10) * 10));
  const layout = useMemo(() => layoutOf(st, W, H), [st, W, H]);
  const frozen = Math.min(tab.freeze?.rows ?? 0, 20);
  /** The selection cut to the used cells. */
  const tight: Range = { ...g, r1: Math.max(g.r0, Math.min(g.r1, used.h - 1)), c1: Math.max(g.c0, Math.min(g.c1, used.w - 1)) };
  const fullRows = g.c0 === 0 && g.c1 === W - 1;
  const fullCols = g.r0 === 0 && g.r1 === H - 1;

  const onTab = (fn: (t: Tab) => Tab): boolean => change((s) => S.withTab(s, tab.id, fn));
  const put = (edits: O.Edits): boolean => (edits.length ? change((s) => S.putCells(s, tab.id, edits)) : true);

  // ---- Editing cells ----
  const textAt = (at: Pos): string => (tab.from !== undefined ? S.show(S.cellAt(grid.values, at.r, at.c)) : S.editable(S.cellAt(tab.rows, at.r, at.c), st.at(at.r, at.c)));
  const begin = (text?: string, where: Editing['where'] = 'cell'): void => {
    if (!editable) return;
    setEdit({ at: sel.a, text: text ?? textAt(sel.a), where, fresh: text !== undefined });
  };
  const commit = (dr: number, dc: number, all = false): void => {
    if (!edit) return;
    let text = edit.text;
    if (text.startsWith('=')) {
      const open = (text.replace(/"[^"]*"/gu, '').match(/\(/gu)?.length ?? 0) - (text.replace(/"[^"]*"/gu, '').match(/\)/gu)?.length ?? 0);
      if (open > 0) text += ')'.repeat(open);
    }
    const { r, c } = edit.at;
    const v = S.typed(text, st.at(r, c));
    if (S.isFormula(v)) {
      const why = S.formulaProblem(v);
      if (why) return say(`The formula ${why}`, true);
    }
    let edits: O.Edits = [[r, c, v]];
    if (all && S.area(g) > 1 && S.area(g) <= 10_000) {
      edits = [];
      for (let y = g.r0; y <= g.r1; y++) for (let x = g.c0; x <= g.c1; x++) edits.push([y, x, O.moved(v, y - r, x - c)]);
    }
    const unchanged = text === textAt(edit.at) && !all;
    if (!unchanged) {
      const guess = typeof v === 'number' && !st.at(r, c).format && !st.col(c)?.format ? (/^\s*-?\$/u.test(text) ? 'usd' : /%\s*$/u.test(text) ? 'percent' : undefined) : undefined;
      const ok = change((s) => {
        const n = S.putCells(s, tab.id, edits);
        return guess ? S.withTab(n, tab.id, (t) => S.restyle(t, S.span(edit.at), { format: guess })) : n;
      });
      if (!ok) return;
    }
    setEdit(undefined);
    if (!all && (dr || dc)) {
      const to = { r: Math.max(0, Math.min(H - 1, r + dr)), c: Math.max(0, Math.min(W - 1, c + dc)) };
      setSel({ a: to, b: to });
    }
    if (edit.where === 'bar') refocus();
  };

  // ---- Clipboard ----
  const shownAt = (r: number, c: number): string => {
    const a = S.addr(r, c);
    return grid.errors?.[a] ?? S.show(S.cellAt(grid.values, r, c), st.at(r, c).format ?? grid.formats?.[a]);
  };
  const copy = (cut: boolean): string | undefined => {
    if (S.area(tight) > S.SHEET_LIMITS.cells) return say('Select fewer cells to copy', true), undefined;
    const rows: string[][] = [];
    for (let r = tight.r0; r <= tight.r1; r++) {
      const row: string[] = [];
      for (let c = tight.c0; c <= tight.c1; c++) row.push(shownAt(r, c));
      rows.push(row);
    }
    const text = O.clipText(rows);
    clip.current = tab.from === undefined ? { text, from: tight, tab: tab.id, cells: O.grab(tab.rows, tight), cut: cut && editable } : undefined;
    bump((n) => n + 1);
    return text;
  };
  const paste = (text: string): void => {
    if (!editable) return;
    const k = clip.current;
    try {
      if (O.sameClip(k, text)) {
        const { edits, range } = O.paste(k.cells, k.cut ? S.span(sel.a) : g, k.cut ? undefined : k.from);
        if (k.cut) {
          change((s) => S.putCells(S.putCells(s, k.tab, O.clear(s.tabs.find((t) => t.id === k.tab)?.rows, k.from)), tab.id, edits));
          clip.current = undefined;
        } else put(edits);
        setSel(selOf(range));
      } else if (text) {
        const { edits, range } = O.paste(O.parseClip(text, g, st), g);
        if (put(edits)) setSel(selOf(range));
      }
    } catch (e) {
      say(messageOf(e), true);
    }
  };
  const fill = (to: Range): void => {
    if (put(O.fillTo(tab.rows, g, to))) setSel(selOf(to));
  };
  const fillDir = (down: boolean): void => {
    const q = fullCols || fullRows ? tight : g;
    if (down) {
      if (q.r0 === q.r1) q.r0 > 0 && put(O.fillTo(tab.rows, { ...q, r0: q.r0 - 1, r1: q.r0 - 1 }, { ...q, r0: q.r0 - 1 }, false));
      else put(O.fillTo(tab.rows, { ...q, r1: q.r0 }, q, false));
    } else if (q.c0 === q.c1) q.c0 > 0 && put(O.fillTo(tab.rows, { ...q, c0: q.c0 - 1, c1: q.c0 - 1 }, { ...q, c0: q.c0 - 1 }, false));
    else put(O.fillTo(tab.rows, { ...q, c1: q.c0 }, q, false));
  };

  // ---- Structure ----
  const reshape = async (axis: 'row' | 'col', at: number, n: number): Promise<void> => {
    if (!editable || working) return;
    const before = p.latest();
    const how = { axis, at, n };
    setWorking(true);
    try {
      const c = await p.calc();
      const next = c ? await c.reshape(before, tab.id, how).catch(() => S.reshape(before, tab.id, how)) : S.reshape(before, tab.id, how);
      if (p.latest() !== before) return say('The sheet changed meanwhile. Try again.', true);
      change(() => next);
      clip.current = undefined;
      if (n < 0) setSel(selOf(S.span(axis === 'row' ? { r: at, c: g.c0 } : { r: g.r0, c: at })));
    } finally {
      setWorking(false);
    }
  };
  const sort = (desc: boolean): void => {
    const whole = S.area(g) === 1 || fullCols;
    let q: Range = whole ? { r0: 0, c0: 0, r1: used.h - 1, c1: used.w - 1 } : tight;
    if (grid.header && q.r0 === 0) q = { ...q, r0: 1 };
    if (q.r1 > q.r0) put(O.sortRows(tab.rows, grid.values, q, sel.a.c, desc));
  };

  // ---- Style ----
  const here = st.at(sel.a.r, sel.a.c);
  const target: Range = fullCols && fullRows ? { r0: 0, c0: 0, r1: S.MAX_ROW - 1, c1: Math.max(used.w - 1, 0) } : fullCols ? { ...g, r1: S.MAX_ROW - 1 } : fullRows ? { ...g, c1: S.MAX_COL - 1 } : g;
  const style = (s: { [K in keyof Style]?: Style[K] | undefined }): void => {
    if (writable) onTab((t) => S.restyle(t, target, s));
  };
  const toggle = (k: 'bold' | 'italic' | 'wrap'): void => style({ [k]: here[k] ? undefined : true });
  const clearStyle = (): void => style({ bold: undefined, italic: undefined, wrap: undefined, color: undefined, fill: undefined, align: undefined, format: undefined });

  const autoSum = (): void => {
    const { r, c } = sel.a;
    if (S.area(g) > 1) {
      const edits: O.Edits = [];
      const q = tight;
      for (let x = q.c0; x <= q.c1; x++) {
        const r0 = grid.header && q.r0 === 0 ? 1 : q.r0;
        if (r0 <= q.r1 && typeof S.cellAt(grid.values, q.r1, x) === 'number') edits.push([q.r1 + 1, x, `=SUM(${S.addr(r0, x)}:${S.addr(q.r1, x)})`]);
      }
      if (!edits.length) return say('Select some numbers to sum', true);
      return void put(edits);
    }
    const num = (y: number, x: number): boolean => typeof S.cellAt(grid.values, y, x) === 'number';
    let y = r;
    while (y > 0 && num(y - 1, c)) y--;
    let x = c;
    while (x > 0 && num(r, x - 1)) x--;
    const ref = y < r ? `${S.addr(y, c)}:${S.addr(r - 1, c)}` : x < c ? `${S.addr(r, x)}:${S.addr(r, c - 1)}` : '';
    setEdit({ at: sel.a, text: `=SUM(${ref})`, where: 'cell', fresh: false });
  };

  const onKey = (e: React.KeyboardEvent): boolean => {
    const mod = e.metaKey || e.ctrlKey;
    const k = e.key.toLowerCase();
    if (e.key === 'Escape' && clip.current) {
      clip.current = undefined;
      bump((n) => n + 1);
      return true;
    }
    if (!writable) return false;
    if (mod && k === 'z') return (e.shiftKey ? p.redo : p.undo)(), true;
    if (mod && k === 'y') return p.redo(), true;
    if (mod && k === 'b') return toggle('bold'), true;
    if (mod && k === 'i') return toggle('italic'), true;
    if (!editable) return false;
    if (e.key === 'Delete' || e.key === 'Backspace') return put(O.clear(tab.rows, g)), true;
    if (mod && k === 'd') return fillDir(true), true;
    if (mod && k === 'r') return fillDir(false), true;
    return false;
  };

  // ---- Tabs ----
  const addTab = (t: Partial<Tab>, base = 'Sheet', meta?: Props): string | undefined => {
    const s = p.latest();
    const title = O.freshTitle(s, base);
    const id = S.idFor(title, S.takenNames(s, meta ?? file.meta));
    const why = apply((x) => ({ ...x, tabs: [...x.tabs, { id, title, ...t }] }), meta);
    if (!why) {
      setTabId(id);
      refocus();
    }
    return why;
  };
  const close = (): void => {
    setDialog(undefined);
    refocus();
  };
  const fromData = (): void =>
    setDialog(
      <FromData
        close={close}
        done={(source, fields, title) => {
          const data = isProps(file.meta['data']) ? file.meta['data'] : {};
          const name = S.idFor(`${title}_data`, S.takenNames(sheet, file.meta));
          return addTab({ from: `$${name}`, ...(fields.length ? { fields } : {}), freeze: { rows: 1 } }, title, { ...file.meta, data: { ...data, [name]: source } });
        }}
      />,
    );
  const duplicate = (t: Tab): void => {
    const { id: _, title, widgets: __, ...rest } = t;
    const why = addTab(rest, title);
    if (why) say(why, true);
  };
  const shift = (t: Tab, by: number): void => {
    change((s) => {
      const tabs = s.tabs.slice();
      const i = tabs.findIndex((x) => x.id === t.id);
      tabs.splice(i, 1);
      tabs.splice(i + by, 0, t);
      return { ...s, tabs };
    });
  };
  const tabMenu = (t: Tab, x: number, y: number): void => {
    const i = sheet.tabs.indexOf(t);
    const set = (fn: (t: Tab) => Tab) => () => void change((s) => S.withTab(s, t.id, fn));
    setMenu({
      x, y,
      items: [
        { label: 'Rename', run: () => setRenaming(t.id) },
        { label: 'Duplicate', run: () => duplicate(t) },
        { label: 'Move left', off: i === 0, run: () => shift(t, -1) },
        { label: 'Move right', off: i === sheet.tabs.length - 1, run: () => shift(t, 1) },
        '-',
        { label: 'First row is a header', on: t.header !== false, run: set(({ header, ...o }) => (header === false ? o : { ...o, header: false })) },
        { label: 'Freeze first row', on: Boolean(t.freeze?.rows), run: set(({ freeze, ...o }) => (freeze?.rows ? o : { ...o, freeze: { rows: 1 } })) },
        '-',
        { label: 'Delete tab', danger: true, off: sheet.tabs.length < 2, run: () => void change((s) => S.removeTab(s, t.id)) },
      ],
    });
  };

  // ---- Import and export ----
  const stem = nameOf(typedStem(p.path));
  const report = (what: string, notes: string[]): void => say(notes.length ? `${what}. ${notes.join('. ')}.` : what);
  const importFile = async (f: File): Promise<void> => {
    setWorking(true);
    try {
      const base = f.name.replace(/\.[^.]*$/u, '');
      let got: Sheet;
      let notes: string[];
      if (/\.xlsx$/iu.test(f.name)) {
        const c = await p.calc();
        if (!c) throw new Error("xlsx files can't be read here");
        ({ sheet: got, notes } = await c.readXlsx(new Uint8Array(await f.arrayBuffer()), S.takenNames(p.latest(), file.meta)));
      } else {
        if (f.size > 2 * S.SHEET_LIMITS.bytes) throw new Error('That file is too large');
        const r = readCsv(await f.text());
        notes = r.notes;
        got = { tabs: [{ id: S.idFor(base, S.takenNames(p.latest(), file.meta)), title: O.freshTitle({ tabs: [] }, base), freeze: { rows: 1 }, rows: r.rows }] };
      }
      if (!got.tabs.length) throw new Error('That file has no tabs');
      const ok = change((s) => {
        const blank = s.tabs.length === 1 && !s.tabs[0]!.rows?.length && !s.tabs[0]!.from && !s.tabs[0]!.widgets?.length && !s.names;
        const kept = blank ? [] : s.tabs;
        let add = got;
        const seen: Sheet = { tabs: [...kept] };
        for (const t of got.tabs) {
          const title = O.freshTitle(seen, t.title);
          add = S.renameTab(add, t.id, title);
          seen.tabs.push({ ...t, title });
        }
        return { ...s, ...(add.names ? { names: { ...s.names, ...add.names } } : {}), tabs: [...kept, ...add.tabs] };
      });
      if (ok) {
        setTabId(got.tabs[0]!.id);
        report(`Imported ${f.name}`, notes);
      }
    } catch (e) {
      say(messageOf(e), true);
    } finally {
      setWorking(false);
    }
  };
  const exportCsv = (): void => {
    download(`${stem}${sheet.tabs.length > 1 ? `-${tab.title}` : ''}.csv`, writeCsv(grid), 'text/csv');
    const has = tab.rows?.some((r) => r.some(S.isFormula)) || tab.styles || tab.widgets;
    report(`Exported ${tab.title}`, has ? ['CSV keeps values only, without formulas, formatting, or widgets'] : []);
  };
  const exportXlsx = async (): Promise<void> => {
    setWorking(true);
    try {
      const c = await p.calc();
      if (!c) throw new Error("xlsx files can't be written here");
      const r = await c.writeXlsx(sheet, inputs);
      download(`${stem}.xlsx`, r.bytes as BlobPart, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      report('Exported the workbook', r.notes);
    } catch (e) {
      say(messageOf(e), true);
    } finally {
      setWorking(false);
    }
  };

  // ---- Widgets ----
  const place = (s: Sheet, block: Block, base: string, cols = 5, rows = 11): void => {
    const id = S.idFor(base, S.takenNames(s, file.meta));
    const taken = (tab.widgets ?? []).length;
    const c = S.area(g) > 1 || used.w ? Math.min(used.w + 1, 200) : sel.a.c;
    const r = S.area(g) > 1 || used.w ? 1 + taken * 2 : sel.a.r;
    const w: SheetWidget = { id, at: { anchor: S.addr(r, c + (taken % 3)), cols, rows }, block };
    change(() => S.withTab(s, tab.id, (t) => ({ ...t, widgets: [...(t.widgets ?? []), w] })));
  };
  const insert = (kind: Kind): void => {
    if (tab.header === false) return say('Turn on "First row is a header" for this tab first', true);
    const part = S.area(g) > 1 && !fullCols ? tight : undefined;
    const q = part ?? { r0: 0, c0: 0, r1: used.h - 1, c1: used.w - 1 };
    if (q.r1 <= q.r0) return say('Add a header row and some data first', true);
    const fields = S.headers(grid.values[q.r0], q.c0, q.c1 - q.c0 + 1);
    const numeric = fields.filter((_, i) => typeof S.cellAt(grid.values, q.r0 + 1, q.c0 + i) === 'number');
    const { sheet: next, name } = O.bindRange(sheet, tab, part, file.meta);
    if (kind === 'Table') return place(next, blockFor(kind, name, '', ''), 'table');
    setDialog(<Insert kind={kind} fields={fields} numeric={numeric} scope={part ? S.rangeText(part) : tab.title} close={close} done={(x, y, chart, title) => place(next, blockFor(kind, name, x, y, chart, title), kind.toLowerCase(), kind === 'Metrics' ? 6 : 5, kind === 'Metrics' ? 5 : 11)} />);
  };
  /** Places a widget at the size it declares, asking for inputs it requires. */
  const addWidget = async (block: Block, base: string, path: string | undefined): Promise<void> => {
    let def: WidgetDef | undefined;
    const entry = path && kindOf(path) === 'widget' ? docs.get(path) : undefined;
    if (entry) def = await docs.load(entry).then((v) => widgetOf(v.text).def, () => undefined);
    const cols = def?.size ? Math.max(2, Math.min(12, Math.round(def.size.width / COL))) : 6;
    const rows = def?.size ? Math.max(4, Math.min(30, Math.round((def.size.height + ROW) / ROW))) : 12;
    const s = p.latest();
    if (!def || !Object.keys(startInputs(def, {})).length) return place(s, block, base, cols, rows);
    const many = S.area(g) > 1;
    const filled = tab.header !== false && used.h > 1;
    const table = filled ? O.bindRange(s, tab, many && !fullCols && tight.r1 > tight.r0 ? tight : undefined, file.meta) : undefined;
    const one = !many && typeof S.cellAt(grid.values, sel.a.r, sel.a.c) === 'number' ? O.bindRange(table?.sheet ?? s, tab, g, file.meta) : undefined;
    const props = { ...block.props, ...startInputs(def, { ...(table ? { table: table.name } : {}), ...(one ? { cell: one.name } : {}) }) };
    const used_ = (n: string | undefined): boolean => n !== undefined && Object.values(props).includes(`$${n}`);
    const next = used_(one?.name) ? one!.sheet : used_(table?.name) ? table!.sheet : s;
    setDialog(
      <EditWidget
        adding={def.title || base}
        block={{ ...block, props }}
        close={close}
        done={(b) => place(p.latest() === s ? next : p.latest(), b, base, cols, rows)}
      />,
    );
  };
  const embed = (): void =>
    pick(p.path, (f) => {
      const of = docs.refTo(p.path, f.path, 'embed');
      void addWidget({ name: 'Embed', props: { of } }, 'widget', f.path);
    });
  const onWidget = useCallback((id: string, fn: (w: SheetWidget) => SheetWidget | undefined) => {
    change((s) => ({
      ...s,
      tabs: s.tabs.map((t) => {
        if (!t.widgets?.some((w) => w.id === id)) return t;
        const { widgets, ...rest } = t;
        const left = widgets.flatMap((w) => (w.id === id ? (fn(w) ?? []) : w));
        return left.length ? { ...rest, widgets: left } : rest;
      }),
    }));
  }, [change]);
  const moveW = useCallback((id: string, at: Spot) => onWidget(id, (w) => ({ ...w, at })), [onWidget]);
  const dropW = useCallback((id: string) => onWidget(id, () => undefined), [onWidget]);
  const editW = useCallback((id: string) => {
    const w = p.latest().tabs.flatMap((t) => t.widgets ?? []).find((x) => x.id === id);
    if (w) setDialog(<EditWidget block={w.block} close={() => setDialog(undefined)} done={(block) => onWidget(id, (x) => ({ ...x, block }))} />);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onWidget]);
  const overlay = useMemo(
    () => tab.widgets?.map((w) => <Float key={w.id} w={w} layout={layout} editable={writable} onMove={moveW} onEdit={editW} onRemove={dropW} />),
    [tab.widgets, layout, writable, moveW, editW, dropW],
  );

  // ---- Names and navigation ----
  const hereRef = S.targetText(tab.title, fullCols || fullRows ? target : g, false);
  const go = (text: string): boolean => {
    const t = text.trim();
    const named = Object.entries(sheet.names ?? {}).find(([n]) => S.sameTab(n, t));
    const to = S.parseTarget(named ? named[1] : t);
    if (!to) return false;
    const dest = to.tab === undefined ? tab : sheet.tabs.find((x) => S.sameTab(x.title, to.tab!) || x.id === to.tab);
    if (!dest) return false;
    const q = { ...to.range, r1: Math.min(to.range.r1, Math.max(H, to.range.r0 + 1) - 1), c1: Math.min(to.range.c1, Math.max(W, to.range.c0 + 1) - 1) };
    setTabId(dest.id);
    setSels((s) => ({ ...s, [dest.id]: selOf(q) }));
    return true;
  };
  const names = (): void =>
    setDialog(<Names sheet={sheet} here={hereRef} editable={writable} close={close} go={(r) => void go(r)} save={(n) => {
      const why = apply(({ names: _, ...s }) => (Object.keys(n).length ? { ...s, names: n } : s));
      if (why) throw new Error(why);
    }} />);

  // ---- Menus ----
  const below = (e: React.MouseEvent<HTMLElement>, items: Item[]): void => {
    const r = e.currentTarget.getBoundingClientRect();
    setMenu({ x: r.left, y: r.bottom + 4, items });
  };
  const swatches = (k: 'color' | 'fill', all: string[]): Item[] => [
    { custom: (
      <div className="sheet-swatches">
        {all.map((c) => (
          <button key={c} type="button" role="menuitem" aria-label={c} style={{ background: c }} onClick={() => (setMenu(undefined), style({ [k]: c }), refocus())} />
        ))}
      </div>
    ) },
    { label: k === 'fill' ? 'No fill' : 'Default color', run: () => style({ [k]: undefined }) },
  ];
  const formatItems = (): Item[] => [
    ...FORMATS.map(([f, label, hint]): Item => ({ label, hint, on: here.format === f, run: () => style({ format: f }) })),
    { label: 'Custom…', on: Boolean(here.format && !FORMATS.some(([f]) => f === here.format)), run: () => setDialog(<Ask title="Custom format" label="Excel format code" value={here.format ?? ''} hint="#,##0.0 kg" close={close} done={(v) => style({ format: v || undefined })} />) },
    '-',
    { label: 'Column holds dates', on: st.col(sel.a.c)?.type === 'date', run: () => void onTab((t) => {
      let o = t;
      for (let c = g.c0; c <= Math.min(g.c1, g.c0 + 50); c++) o = S.setColumn(o, c, { type: st.col(sel.a.c)?.type === 'date' ? undefined : 'date' });
      return o;
    }) },
  ];
  const insertItems = (): Item[] => [
    ...(knows('Chart', docs.views.blocks) ? [{ label: 'Chart', run: () => insert('Chart') }] : []),
    { label: 'Bars', run: () => insert('Bars') },
    { label: 'Metrics', run: () => insert('Metrics') },
    { label: 'Table', run: () => insert('Table') },
    { label: 'Note', run: () => setDialog(<EditWidget block={{ name: 'Callout', props: {}, body: '' }} close={close} done={(b) => place(p.latest(), b, 'note', 3, 5)} />) },
    '-',
    ...Object.keys(scope.imports ?? {}).map((n): Item => ({ label: n, run: () => {
      const ref = importedFile(scope.imports?.[n]);
      void addWidget({ name: n, props: {} }, n, ref ? docs.locate(p.path, ref, 'embed')?.file.path : undefined);
    } })),
    { label: 'Widget or file…', run: embed },
  ];
  const moreItems = (): Item[] => [
    ...(writable ? [{ label: 'Import CSV or xlsx…', run: () => picker.current?.click() }] : []),
    { label: 'Export tab as CSV', run: exportCsv, off: tab === EMPTY },
    { label: 'Export as xlsx', run: () => void exportXlsx(), off: !hasEngine() || tab === EMPTY },
    ...(writable && tab !== EMPTY ? ['-' as const, { label: frozen ? 'Unfreeze rows' : `Freeze through row ${sel.a.r + 1}`, run: () => void onTab(({ freeze: _, ...t }) => (frozen ? t : { ...t, freeze: { rows: Math.min(20, sel.a.r + 1) } })) }] : []),
  ];
  const cellMenu = (x: number, y: number, what: 'cell' | 'row' | 'col'): void => {
    const r = g;
    const [nr, nc] = [r.r1 - r.r0 + 1, r.c1 - r.c0 + 1];
    const n = (k: number, w: string): string => (k === 1 ? w : `${k} ${w}s`);
    const items: Item[] = [
      { label: 'Copy', hint: `${MOD}C`, run: () => void navigator.clipboard?.writeText(copy(false) ?? '') },
    ];
    if (editable) {
      items.push(
        { label: 'Cut', hint: `${MOD}X`, run: () => void navigator.clipboard?.writeText(copy(true) ?? '') },
        { label: 'Paste', hint: `${MOD}V`, run: () => void navigator.clipboard?.readText().then(paste, () => say(`Press ${MOD}V to paste`)) },
        '-',
      );
      if (what !== 'col') items.push({ label: `Insert ${n(nr, 'row')} above`, run: () => void reshape('row', r.r0, nr) }, { label: `Insert ${n(nr, 'row')} below`, run: () => void reshape('row', r.r1 + 1, nr) });
      if (what !== 'row') items.push({ label: `Insert ${n(nc, 'column')} left`, run: () => void reshape('col', r.c0, nc) }, { label: `Insert ${n(nc, 'column')} right`, run: () => void reshape('col', r.c1 + 1, nc) });
      if (what !== 'col') items.push({ label: `Delete ${n(nr, 'row')}`, run: () => void reshape('row', r.r0, -nr) });
      if (what !== 'row') items.push({ label: `Delete ${n(nc, 'column')}`, run: () => void reshape('col', r.c0, -nc) });
      items.push('-', { label: 'Sort A → Z', run: () => sort(false) }, { label: 'Sort Z → A', run: () => sort(true) }, '-', { label: 'Name this range…', run: names }, { label: 'Clear contents', run: () => void put(O.clear(tab.rows, r)) }, { label: 'Clear formatting', run: clearStyle });
    }
    setMenu({ x, y, items });
  };
  // A right click selects and opens the menu before the next render.
  const pendingMenu = useRef<[number, number, 'cell' | 'row' | 'col'] | undefined>(undefined);
  useEffect(() => {
    const m = pendingMenu.current;
    if (m) {
      pendingMenu.current = undefined;
      cellMenu(...m);
    }
  });

  // ---- Formula bar ----
  const barText = edit ? edit.text : textAt(sel.a);
  const marks = useMemo(() => {
    if (!edit?.text.startsWith('=')) return undefined;
    return S.formulaRefs(edit.text)
      .filter((x) => x.tab === undefined || S.sameTab(x.tab, tab.title))
      .slice(0, 12)
      .map((x) => {
        const b = x.b ?? x.a;
        return S.span({ r: x.a.r ?? 0, c: x.a.c ?? 0 }, { r: Math.min(b.r ?? H - 1, H - 1), c: Math.min(b.c ?? W - 1, W - 1) });
      });
  }, [edit?.text, tab.title, H, W]); // eslint-disable-line react-hooks/exhaustive-deps
  const word = edit?.text.startsWith('=') ? /(?:^|[=(,+\-*/&<> ])([A-Za-z]{2,})$/u.exec(edit.text)?.[1] : undefined;
  const hints = word ? [...Object.keys(sheet.names ?? {}), ...O.FUNCTIONS].filter((f) => f.toUpperCase().startsWith(word.toUpperCase()) && f.toUpperCase() !== word.toUpperCase()).slice(0, 6) : [];
  const complete = (f: string): void => {
    if (!edit || !word) return;
    const isName = Object.hasOwn(sheet.names ?? {}, f);
    setEdit({ ...edit, text: edit.text.slice(0, -word.length) + f + (isName ? '' : '(') });
  };

  const stats = useMemo(() => {
    if (S.area(tight) < 2) return '';
    let [sum, n, count] = [0, 0, 0];
    for (let r = tight.r0; r <= tight.r1; r++)
      for (let c = tight.c0; c <= tight.c1; c++) {
        const v = S.cellAt(grid.values, r, c);
        if (v !== null) count++;
        if (typeof v === 'number') (sum += v), n++;
      }
    if (!n) return count ? `Count ${count}` : '';
    const f = st.at(tight.r1, tight.c0).format;
    const fmt = f && !S.isDateCode(f) ? f : 'number';
    return `Sum ${S.show(sum, fmt)}   Avg ${S.show(sum / n, fmt ?? 'number')}   Count ${count}`;
  }, [grid.values, st, tight.r0, tight.r1, tight.c0, tight.c1]); // eslint-disable-line react-hooks/exhaustive-deps

  const [jump, setJump] = useState<string>();
  const Align = here.align === 'center' ? AlignCenter : here.align === 'right' ? AlignRight : AlignLeft;
  const dataProblems = (scope.data?.problems ?? []).filter((x) => x.name);
  const status = working || busy ? 'Calculating…' : '';

  return (
    <>
      <div className="sheet-bar" role="toolbar" aria-label="Sheet tools">
        {writable && (
          <>
            <Tool label="Undo" off={!p.canUndo} run={p.undo}><Undo2 size={15} /></Tool>
            <Tool label="Redo" off={!p.canRedo} run={p.redo}><Redo2 size={15} /></Tool>
            <i />
            <Tool label="Number format" wide run={(e) => below(e, formatItems())}>
              {FORMATS.find(([f]) => f === here.format)?.[1] ?? 'Custom'}
              <ChevronDown size={13} />
            </Tool>
            <i />
            <Tool label="Bold" on={Boolean(here.bold)} run={() => toggle('bold')}><Bold size={15} /></Tool>
            <Tool label="Italic" on={Boolean(here.italic)} run={() => toggle('italic')}><Italic size={15} /></Tool>
            <Tool label="Text color" run={(e) => below(e, swatches('color', INKS))}><Baseline size={15} color={here.color} /></Tool>
            <Tool label="Fill color" run={(e) => below(e, swatches('fill', FILLS))}><PaintBucket size={15} /></Tool>
            <i />
            <Tool label="Alignment" run={(e) => below(e, (['left', 'center', 'right'] as const).map((a) => ({ label: a[0]!.toUpperCase() + a.slice(1), on: here.align === a, run: () => style({ align: here.align === a ? undefined : a }) })))}><Align size={15} /></Tool>
            <Tool label="Wrap text" on={Boolean(here.wrap)} run={() => toggle('wrap')}><WrapText size={15} /></Tool>
            <i />
            <Tool label="Sum" off={!editable} run={autoSum}><Sigma size={15} /></Tool>
            <Tool label="Insert" wide off={tab === EMPTY} run={(e) => below(e, insertItems())}><Blocks size={15} />Insert</Tool>
          </>
        )}
        <Tool label="Named cells" off={tab === EMPTY} run={names}><Tag size={15} /></Tool>
        <span className="docs-grow" />
        <span className="docs-xs docs-faint sheet-status" role='status'>{status}</span>
        {p.status}
        <Tool label="More" run={(e) => below(e, moreItems())}><Ellipsis size={16} /></Tool>
        <input ref={picker} type="file" hidden accept=".csv,.tsv,.txt,.xlsx" aria-label="Import a file" onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = '';
          if (f) void importFile(f);
        }} />
      </div>
      {error && <div className="sheet-note bad" role="alert">{error}</div>}
      {dataProblems.slice(0, 2).map((x) => <div key={x.name} className="sheet-note bad" role="alert">Data “{x.name}”: {x.message}</div>)}
      {tab === EMPTY ? (
        <div className="sheet-wait docs-mut">
          {writable ? <button type="button" className="docs-btn" onClick={() => addTab({ freeze: { rows: 1 }, rows: [] })}>Add a tab</button> : 'This sheet is empty.'}
        </div>
      ) : (
        <>
          <div className="sheet-formula">
            <input
              className="sheet-jump"
              aria-label="Go to cell"
              value={jump ?? (fullCols && !fullRows ? `${S.colName(g.c0)}:${S.colName(g.c1)}` : fullRows && !fullCols ? `${g.r0 + 1}:${g.r1 + 1}` : S.rangeText(g))}
              onFocus={(e) => (setJump(e.target.value), e.target.select())}
              onChange={(e) => setJump(e.target.value)}
              onBlur={() => setJump(undefined)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') refocus();
                if (e.key !== 'Enter' || jump === undefined) return;
                if (go(jump)) return refocus();
                const n = jump.trim();
                if (writable && !S.nameProblem(n) && change((s) => ({ ...s, names: { ...s.names, [n]: S.targetText(tab.title, target) } }))) {
                  say(`Named ${S.rangeText(g)} ${n}`);
                  refocus();
                } else say(`There's no cell or name ${n}`, true);
              }}
            />
            <span className="sheet-fx" aria-hidden>fx</span>
            <input
              className="sheet-fx-input"
              aria-label="Formula"
              spellCheck={false}
              readOnly={!editable}
              value={barText}
              onFocus={() => !edit && begin(undefined, 'bar')}
              onChange={(e) => edit && setEdit({ ...edit, text: e.target.value, where: 'bar' })}
              onBlur={() => edit?.where === 'bar' && commit(0, 0)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.preventDefault(), commit(e.shiftKey ? -1 : 1, 0));
                else if (e.key === 'Tab') (e.preventDefault(), hints[0] ? complete(hints[0]) : commit(0, 1));
                else if (e.key === 'Escape') (e.preventDefault(), setEdit(undefined), refocus());
              }}
            />
            {hints.length > 0 && (
              <div className="sheet-hints" role="listbox" aria-label="Suggestions">
                {hints.map((h) => (
                  <button key={h} type="button" role="option" aria-selected={false} onMouseDown={(e) => (e.preventDefault(), complete(h))}>{h}</button>
                ))}
              </div>
            )}
          </div>
          <Derived computed={computed} busy={first} file={file}>
            <Grid
              key={tab.id}
              label={tab.title}
              grid={grid}
              source={busy ? tab.rows : undefined}
              st={st}
              layout={layout}
              frozen={frozen}
              sel={sel}
              onSel={setSel}
              editable={editable}
              edit={edit}
              onEdit={setEdit}
              onCommit={commit}
              onKey={onKey}
              onCopy={copy}
              onPaste={paste}
              onFill={fill}
              onWidth={(c, w) => void onTab((t) => S.setColumn(t, c, { width: w }))}
              onMenu={(x, y, what) => ((pendingMenu.current = [x, y, what]), bump((n) => n + 1))}
              begin={(t) => begin(t)}
              marks={marks}
              copied={clip.current?.tab === tab.id ? clip.current.from : undefined}
              overlay={overlay}
              focusRef={focusRef}
            />
          </Derived>
        </>
      )}
      <div className="sheet-foot">
        {writable && (
          <Tool label="Add tab" run={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            setMenu({ x: r.left, y: r.top - 84, items: [{ label: 'Blank tab', run: () => { const why = addTab({ freeze: { rows: 1 }, rows: [] }); if (why) say(why, true); } }, { label: 'Tab from data…', run: fromData }] });
          }}><Plus size={15} /></Tool>
        )}
        <div className="sheet-tabs" role="tablist" aria-label="Tabs">
          {sheet.tabs.map((t) =>
            renaming === t.id ? (
              <input
                key={t.id}
                className="sheet-rename"
                aria-label="Tab name"
                autoFocus
                maxLength={31}
                defaultValue={t.title}
                onFocus={(e) => e.target.select()}
                onBlur={(e) => {
                  setRenaming(undefined);
                  const v = e.target.value.trim();
                  if (v && v !== t.title && e.target.dataset['skip'] === undefined) change((s) => S.renameTab(s, t.id, v));
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') e.currentTarget.dataset['skip'] = '1';
                  if (e.key === 'Enter' || e.key === 'Escape') e.currentTarget.blur();
                }}
              />
            ) : (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={t.id === tab.id}
                onClick={(e) => {
                  if (edit) commit(0, 0);
                  if (t.id === tab.id && writable && e.detail === 1 && (e.target as HTMLElement).closest('svg.more')) {
                    const r = e.currentTarget.getBoundingClientRect();
                    tabMenu(t, r.left, r.top - 290);
                  }
                  setTabId(t.id);
                }}
                onDoubleClick={() => writable && setRenaming(t.id)}
                onContextMenu={(e) => {
                  if (!writable) return;
                  e.preventDefault();
                  setTabId(t.id);
                  tabMenu(t, e.clientX, e.clientY);
                }}
              >
                {t.from !== undefined && <Database size={12} aria-label="From data" />}
                {t.title}
                {writable && t.id === tab.id && <ChevronDown size={12} className="more" />}
              </button>
            ),
          )}
        </div>
        <span className="sheet-stats">{tab.from !== undefined && !stats ? `Read-only, from ${tab.from}` : stats}</span>
      </div>
      {menu && <Menu {...menu} close={() => (setMenu(undefined), refocus())} />}
      {dialog}
      {pickUi}
    </>
  );
}
