import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { isProps, own, put, type Props } from '../json.js';
import { direct, isFormula, literal, needsCalc, scopeOf, type Computed, type Sheet } from '../sheet/index.js';
import type { CalcClient } from '../sheetcalc/index.js';
import type { TypedFile } from '../typed/types.js';
import { messageOf } from '../view/context.js';
import { ScopeContext, useScope, type Scope } from '../view/scope.js';
import { writeYaml } from '../yaml.js';
import { hasEngine, sharedCalc } from './config.js';

/** The `data` values a sheet's `from` tabs read. */
export function inputsOf(s: Scope): Props {
  const data = own(s.doc.meta, 'data');
  const out: Props = {};
  if (isProps(data) && s.data) for (const k of Object.keys(data)) put(out, k, own(s.data.values, k) ?? null);
  return out;
}

/**
 * A stand-in source that loads the file's `data` once, however often its
 * cells change. Its one empty tab makes the host load even without `data`,
 * which tells the host where values handed to widgets came from.
 */
export function dataOnly(f: TypedFile): string {
  const data = own(f.meta, 'data');
  // Reading back a widget's output takes the whole file.
  if (isProps(data) && Object.values(data).some((v) => typeof v === 'string' && v.trim().startsWith('#'))) return f.source;
  const meta: Props = { doc: 1 };
  for (const k of ['state', 'data', 'import']) {
    const v = own(f.meta, k);
    if (v !== undefined) meta[k] = v;
  }
  const root = { ...meta, sheet: { tabs: [{ id: '__sheet', title: 'Sheet' }] } };
  return f.encoding === 'json' ? JSON.stringify(root) : writeYaml(root);
}

export interface Calc {
  computed: Computed;
  busy: boolean;
  /** True until the first results arrive. */
  first: boolean;
  error?: string;
}

/** Values to show while the engine works: fresh literals, earlier results. */
function meanwhile(s: Sheet, inputs: Props, last: Computed | undefined): Computed {
  const d = direct(s, inputs);
  if (!last) return d;
  return {
    ...d,
    grids: d.grids.map((g, i) => {
      const old = last.grids.find((x) => x.id === g.id);
      const rows = s.tabs[i]!.rows;
      if (!old || !rows) return g;
      const values = rows.map((row, r) => row.map((v, c) => (isFormula(v) ? (old.values[r]?.[c] ?? null) : literal(v))));
      old.values.forEach((row, r) =>
        row.forEach((v, c) => {
          if (v === null || (rows[r]?.[c] ?? null) !== null) return;
          while (values.length <= r) values.push([]);
          while (values[r]!.length <= c) values[r]!.push(null);
          values[r]![c] = v;
        }),
      );
      return { ...old, ...g, values };
    }),
  };
}

/** Calculates a sheet, keeping earlier results on screen meanwhile. */
export function useCalc(s: Sheet, inputs: Props, o: { client?: () => Promise<CalcClient | undefined>; live?: boolean; wait?: boolean } = {}): Calc {
  const need = useMemo(() => needsCalc(s) && s.tabs.some((t) => t.rows?.some((r) => r.some(isFormula))), [s]);
  const key = JSON.stringify(inputs);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const stable = useMemo(() => inputs, [key]);
  // Only what affects results.
  const shape = useMemo(
    () => ({ names: s.names, tabs: s.tabs.map(({ id, title, header, from, fields, rows, columns }) => ({ id, title, header, from, fields, rows, columns })) }) as Sheet,
    [s],
  );
  const prev = useRef(shape);
  const same = (a: Sheet, b: Sheet): boolean =>
    a.names === b.names &&
    a.tabs.length === b.tabs.length &&
    a.tabs.every((t, i) => {
      const u = b.tabs[i]!;
      const dates = (x: typeof t): string => Object.entries(x.columns ?? {}).filter(([, v]) => v.type).map(([k]) => k).join();
      return t.id === u.id && t.title === u.title && t.header === u.header && t.from === u.from && t.fields === u.fields && t.rows === u.rows && dates(t) === dates(u);
    });
  if (!same(prev.current, shape)) prev.current = shape;
  const want = prev.current;
  const [got, setGot] = useState<{ of: Sheet; inputs: Props; c?: Computed; error?: string }>();
  const running = useRef(false);
  const [tick, setTick] = useState(0);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const done = got?.of === want && got.inputs === stable;
  const engine = hasEngine();
  useEffect(() => {
    if (!need || !engine || o.wait || done || running.current) return;
    running.current = true;
    void (o.client ?? sharedCalc)()
      .then((c) => c!.calc(want, stable, o.live))
      .then(
        (c) => alive.current && setGot({ of: want, inputs: stable, c }),
        (e) => alive.current && setGot({ of: want, inputs: stable, error: messageOf(e) }),
      )
      .finally(() => {
        running.current = false;
        if (alive.current) setTick((n) => n + 1);
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [need, engine, want, stable, o.wait, done, tick]);
  const first = !got;
  return useMemo(() => ({ ...state(), first: first && need && engine && !done }), [need, engine, done, got, want, stable]); // eslint-disable-line react-hooks/exhaustive-deps
  function state(): Omit<Calc, 'first'> {
    if (!need) return { computed: direct(want, stable), busy: false };
    if (!engine) return { computed: direct(want, stable), busy: false, error: "Formulas can't be calculated here" };
    if (done) return got!.c ? { computed: got!.c, busy: false } : { computed: direct(want, stable), busy: false, error: got!.error };
    return { computed: meanwhile(want, stable, got?.c), busy: true };
  }
}

/** Adds a sheet's computed values to the surrounding scope. */
export function Derived({ computed, busy, file, children }: { computed: Computed; busy: boolean; file?: TypedFile; children: ReactNode }): ReactNode {
  const s = useScope();
  const derived = useMemo(() => scopeOf(computed), [computed]);
  const scope = useMemo<Scope>(() => {
    const base = s.data ?? { values: {}, refs: new Set<string>(), granted: {}, problems: [], waiting: false };
    // `granted` keeps its identity, by which hosts recognize a result.
    const stale = new Set(base.derived ?? []);
    const mine = (v: Props): Props => {
      const out: Props = { ...derived };
      for (const [k, x] of Object.entries(v)) if (!stale.has(k)) put(out, k, x);
      return out;
    };
    return {
      ...s,
      ...(file ? { file } : {}),
      values: mine(s.values),
      data: { ...base, values: mine(base.values), derived: Object.keys(derived), waiting: base.waiting || busy },
    };
  }, [s, derived, busy, file]);
  return <ScopeContext.Provider value={scope}>{children}</ScopeContext.Provider>;
}
