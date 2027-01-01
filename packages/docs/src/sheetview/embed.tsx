import { useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import { isProps, own, type Json, type Props } from '../json.js';
import { addr, colName, direct, needsCalc, placeOf, sheetOf, show, styler, widthOf, type Cell, type Column, type Computed, type Sheet, type Tab } from '../sheet/index.js';
import type { Shown } from '../sheetcalc/index.js';
import { readFile } from '../typed/index.js';
import type { TypedFile } from '../typed/types.js';
import { toText } from '../values.js';
import type { FileProps } from '../view/context.js';
import { Muted, Problem } from '../view/parts.js';
import { FileScope, Placed } from '../view/placement.js';
import { useScope } from '../view/scope.js';
import { dataOnly, Derived, inputsOf, useCalc } from './calc.js';
import { hasEngine } from './config.js';

const MAX_ROWS = 100;
const MAX_COLS = 30;

export function look(st: Column, v: Cell | undefined): CSSProperties {
  return {
    ...(st.bold ? { fontWeight: 600 } : {}),
    ...(st.italic ? { fontStyle: 'italic' } : {}),
    ...(st.color ? { color: st.color } : {}),
    ...(st.fill ? { background: st.fill } : {}),
    textAlign: st.align ?? (typeof v === 'number' ? 'right' : typeof v === 'boolean' ? 'center' : 'left'),
  };
}

/** Rebuilds grids from the values a host derived. */
function fromDerived(s: Sheet, values: Props): Computed {
  const cell = (v: Json | undefined): Cell => (v === undefined || v === null ? null : typeof v === 'object' ? toText(v) : v);
  const d = direct(s);
  return {
    ...d,
    grids: d.grids.map((g) => {
      const v = own(values, g.id);
      if (!Array.isArray(v)) return g;
      if (!g.header) return { ...g, values: v.map((r) => (Array.isArray(r) ? r.map(cell) : [])) };
      const recs = v.filter(isProps);
      const keys = Object.keys(recs[0] ?? {});
      return keys.length ? { ...g, values: [keys, ...recs.map((r) => keys.map((k) => cell(own(r, k))))] } : g;
    }),
  };
}

export default function Embedded({ file, text, hash, within, place }: FileProps): ReactNode {
  const f = readFile(file.path, text);
  const sheet = f && sheetOf(f).sheet;
  const remote = Boolean(sheet && !hasEngine() && needsCalc(sheet));
  const source = useMemo(() => (f ? (remote ? text : dataOnly(f)) : ''), [f, remote, text]);
  if (!f || !sheet) return <Problem>This sheet can't be shown.</Problem>;
  const broken = f.problems.find((p) => p.code === 'syntax');
  if (broken) return <Problem>{broken.message}</Problem>;
  return (
    <FileScope path={file.path} source={source} writer={false} within={within}>
      <Body f={f} sheet={sheet} hash={hash} remote={remote} card={place === 'card'} />
    </FileScope>
  );
}

function Body({ f, sheet, hash, remote, card }: { f: TypedFile; sheet: Sheet; hash?: string; remote: boolean; card: boolean }): ReactNode {
  const s = useScope();
  const inputs = inputsOf(s);
  const waiting = Boolean(s.data?.waiting);
  const calc = useCalc(sheet, inputs, { wait: waiting && sheet.tabs.some((t) => t.from !== undefined) });
  const computed = useMemo(() => (remote && s.data ? fromDerived(sheet, s.data.values) : calc.computed), [remote, s.data, sheet, calc.computed]);
  const [picked, setPicked] = useState<string>();
  const holder = hash ? sheet.tabs.find((t) => t.widgets?.some((w) => w.id === hash)) : undefined;
  const widget = holder?.widgets?.find((w) => w.id === hash);
  const at = hash || picked || sheet.tabs[0]?.id;
  const wrap = (n: ReactNode): ReactNode => (
    <Derived computed={computed} busy={calc.busy} file={f}>
      <div className={`sheet-embed${card ? ' card' : ''}`}>{n}</div>
    </Derived>
  );
  if (widget) return wrap(<Placed block={widget.block} id={widget.id} />);
  if (!at) return <Muted>This sheet is empty.</Muted>;
  const p = placeOf(computed, at);
  if (!p) return <Problem>There's nothing called {at} in this sheet.</Problem>;
  const g = p.grid as Shown;
  const tab: Tab | undefined = sheet.tabs.find((t) => t.id === g.id);
  const st = tab && styler(tab);
  const cell = (r: number, c: number) => {
    const a = addr(r, c);
    const v = g.values[r]?.[c] ?? null;
    const style = st?.at(r, c) ?? {};
    const err = g.errors?.[a];
    return { err, text: err ?? show(v, style.format ?? g.formats?.[a]), css: look(style, v) };
  };
  const loading = (calc.busy || waiting) && !g.values.some((r) => r.some((v) => v !== null));
  if (p.one) {
    const x = cell(p.range.r0, p.range.c0);
    return wrap(<p className={`sheet-value${x.err ? ' docs-err' : ''}`}>{calc.busy && !x.text ? '…' : x.text || '—'}</p>);
  }
  const r = p.range;
  const whole = !at.includes('!') && at === g.id;
  const c1 = Math.min(r.c1, r.c0 + MAX_COLS - 1);
  const cols = Array.from({ length: Math.max(0, c1 - r.c0 + 1) }, (_, i) => r.c0 + i);
  const start = g.header ? r.r0 + 1 : r.r0;
  const end = Math.min(r.r1, start + MAX_ROWS - 1);
  const rows = Array.from({ length: Math.max(0, end - start + 1) }, (_, i) => start + i);
  const more = r.r1 - end;
  const widgets = whole && !card ? (tab?.widgets ?? []) : [];
  return wrap(
    <>
      {!hash && sheet.tabs.length > 1 && (
        <div className="sheet-embed-tabs" role="tablist">
          {sheet.tabs.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={t.id === g.id} onClick={() => setPicked(t.id)}>
              {t.title}
            </button>
          ))}
        </div>
      )}
      {calc.error && !remote && <p className="docs-xs docs-mut">{calc.error}</p>}
      {!cols.length || !widthOf(g.values) ? (
        <Muted>{loading ? 'Loading…' : 'No rows.'}</Muted>
      ) : (
        <div className="doc-table sheet-table">
          <table>
            {g.header && (
              <thead>
                <tr>
                  {cols.map((c) => {
                    const x = cell(r.r0, c);
                    const below = st?.at(r.r0 + 1, c);
                    const num = typeof g.values[r.r0 + 1]?.[c] === 'number';
                    return (
                      <th key={c} style={{ ...x.css, textAlign: st?.at(r.r0, c).align ?? below?.align ?? (num ? 'right' : 'left') }}>
                        {x.text || colName(c)}
                      </th>
                    );
                  })}
                </tr>
              </thead>
            )}
            <tbody>
              {rows.map((i) => (
                <tr key={i}>
                  {cols.map((c) => {
                    const x = cell(i, c);
                    return (
                      <td key={c} style={x.css} className={x.err ? 'docs-err' : undefined}>
                        {x.text}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {more > 0 && <p className="docs-xs docs-mut">{more} more rows</p>}
      {widgets.map((w) => (
        <div key={w.id} className="sheet-embed-widget">
          <Placed block={w.block} id={w.id} />
        </div>
      ))}
    </>,
  );
}
