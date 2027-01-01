// A windowed grid of cells.
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react';
import { addr, area, cellAt, colName, inside, isFormula, rangeText, span, type Cell, type Pos, type Range, type Styler } from '../sheet/index.js';
import { show } from '../sheet/format.js';
import type { Shown } from '../sheetcalc/index.js';
import { look } from './embed.js';
import { edge, fillRange } from './ops.js';

export const ROW = 28;
export const HEAD = 24;
export const GUTTER = 46;
export const COL = 112;

export interface Sel {
  a: Pos;
  b: Pos;
}
export const rangeOf = (s: Sel): Range => span(s.a, s.b);

export interface Layout {
  /** Left edge of each column, and the right edge of the last. */
  xs: number[];
  rows: number;
  x(c: number): number;
  col(x: number): number;
}

export function layoutOf(st: Styler, cols: number, rows: number, widths?: Record<number, number>): Layout {
  const xs = [0];
  for (let c = 0; c < cols; c++) xs.push(xs[c]! + (widths?.[c] ?? st.col(c)?.width ?? COL));
  return {
    xs,
    rows,
    x: (c) => (c <= cols ? xs[c]! : xs[cols]! + (c - cols) * COL),
    col(x) {
      if (x >= xs[cols]!) return cols - 1;
      let [lo, hi] = [0, cols - 1];
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (xs[mid]! <= x) lo = mid;
        else hi = mid - 1;
      }
      return lo;
    },
  };
}

export interface Editing {
  at: Pos;
  text: string;
  /** Where the person is typing. */
  where: 'cell' | 'bar';
  /** Typing replaced the cell, so arrows commit. */
  fresh: boolean;
}

export interface GridProps {
  grid: Shown;
  source: Cell[][] | undefined;
  st: Styler;
  layout: Layout;
  frozen: number;
  sel: Sel;
  onSel(s: Sel): void;
  editable: boolean;
  edit: Editing | undefined;
  onEdit(e: Editing | undefined): void;
  onCommit(dr: number, dc: number, all?: boolean): void;
  onKey(e: React.KeyboardEvent): boolean;
  onCopy(cut: boolean): string | undefined;
  onPaste(text: string): void;
  onFill(to: Range): void;
  onWidth(c: number, w: number | undefined): void;
  onMenu(x: number, y: number, what: 'cell' | 'row' | 'col'): void;
  begin(text?: string): void;
  marks?: Range[];
  copied?: Range;
  overlay?: ReactNode;
  focusRef: { current: (() => void) | undefined };
  label: string;
}

const outside = (t: EventTarget | null): boolean => t instanceof Element && Boolean(t.closest('.sheet-float'));

interface RowProps {
  r: number;
  c0: number;
  c1: number;
  top: number;
  values: Cell[] | undefined;
  src: Cell[] | undefined;
  grid: Shown;
  st: Styler;
  layout: Layout;
  header: boolean;
  picked: boolean;
}

const Row = memo(function Row({ r, c0, c1, top, values, src, grid, st, layout, header, picked }: RowProps): ReactNode {
  const cells: ReactNode[] = [];
  for (let c = c0; c <= c1; c++) {
    const v = values?.[c] ?? null;
    const a = grid.errors || grid.formats ? addr(r, c) : '';
    const err = grid.errors?.[a];
    const s = st.at(r, c);
    const pending = v === null && !err && isFormula(src?.[c]);
    if (v === null && !err && !pending && !s.fill) continue;
    const text = err ?? (pending ? '' : show(v, s.format ?? grid.formats?.[a]));
    const w = layout.xs[c + 1]! - layout.xs[c]!;
    // Text runs into empty neighbors.
    let spill = 0;
    if (typeof v === 'string' && !s.wrap && (!s.align || s.align === 'left') && text.length * 7 > w - 12) {
      let k = c + 1;
      while (k < layout.xs.length - 1 && w + spill < text.length * 8 && (values?.[k] ?? null) === null && !grid.errors?.[addr(r, k)]) spill += layout.xs[k + 1]! - layout.xs[k++]!;
    }
    cells.push(
      <div
        key={c}
        role="gridcell"
        aria-colindex={c + 1}
        data-cell={addr(r, c)}
        className={`sheet-cell${err ? ' err' : ''}${s.wrap ? ' wrap' : ''}${pending ? ' pending' : ''}`}
        style={{ left: GUTTER + layout.xs[c]!, width: w + spill, ...look(s, v), ...(spill && s.fill ? { background: `linear-gradient(to right, ${s.fill} ${w}px, transparent ${w}px)` } : {}) }}
      >
        {text}
      </div>,
    );
  }
  return (
    <div role="row" aria-rowindex={r + 1} className={`sheet-row${header ? ' head' : ''}`} style={{ top, width: GUTTER + layout.xs[layout.xs.length - 1]! }}>
      <div role="rowheader" className={`sheet-rh${picked ? ' on' : ''}`} data-row={r}>
        {r + 1}
      </div>
      {cells}
    </div>
  );
});

export function Grid(p: GridProps): ReactNode {
  const { grid, st, layout, sel, edit, frozen } = p;
  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [view, setView] = useState({ x: 0, y: 0, w: 1000, h: 600 });
  const [fill, setFill] = useState<Range>();
  const [sizing, setSizing] = useState<{ c: number; x: number }>();
  const live = useRef(p);
  live.current = p;
  const cols = layout.xs.length - 1;
  const width = layout.xs[cols]!;
  const g = rangeOf(sel);
  const top = HEAD + frozen * ROW;

  const measure = useCallback(() => {
    const b = box.current;
    if (!b) return;
    // Coarse steps keep scrolling from redrawing every frame.
    const next = { x: Math.floor(b.scrollLeft / 200) * 200, y: Math.floor(b.scrollTop / (ROW * 8)) * ROW * 8, w: b.clientWidth, h: b.clientHeight };
    setView((v) => (v.x === next.x && v.y === next.y && v.w === next.w && v.h === next.h ? v : next));
  }, []);
  useLayoutEffect(() => {
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, [measure]);

  const focus = useCallback(() => input.current?.focus({ preventScroll: true }), []);
  p.focusRef.current = focus;

  const reveal = useCallback((at: Pos) => {
    const b = box.current;
    if (!b) return;
    const { layout: l, frozen: f } = live.current;
    const y = at.r * ROW - f * ROW;
    const h = b.clientHeight - HEAD - f * ROW;
    if (at.r >= f) {
      if (y < b.scrollTop) b.scrollTop = y;
      else if (y + ROW > b.scrollTop + h) b.scrollTop = y + ROW - h;
    }
    const [x0, x1] = [l.x(at.c), l.x(at.c + 1)];
    const w = b.clientWidth - GUTTER;
    if (x0 < b.scrollLeft) b.scrollLeft = x0;
    else if (x1 > b.scrollLeft + w) b.scrollLeft = Math.min(x0, x1 - w);
  }, []);

  const keyed = useRef(false);
  useEffect(() => {
    if (keyed.current) reveal(sel.b);
    keyed.current = false;
  }, [sel, reveal]);

  useEffect(() => {
    if (edit?.where === 'cell' && input.current) {
      const i = input.current;
      if (document.activeElement !== i) i.focus({ preventScroll: true });
      i.setSelectionRange(i.value.length, i.value.length);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [edit?.at, edit?.where]);

  const hit = (cx: number, cy: number): Pos => {
    const b = box.current!;
    const r = b.getBoundingClientRect();
    const { layout: l, frozen: f } = live.current;
    const y = cy - r.top - HEAD;
    const row = Math.floor((y < f * ROW ? y : y + b.scrollTop) / ROW);
    return { r: Math.max(0, Math.min(l.rows - 1, row)), c: l.col(Math.max(0, cx - r.left - GUTTER + b.scrollLeft)) };
  };

  const drag = (e: React.PointerEvent, move: (at: Pos) => void, end?: () => void, back = 0): void => {
    let last = { x: e.clientX, y: e.clientY };
    const b = box.current!;
    const timer = setInterval(() => {
      const r = b.getBoundingClientRect();
      const dy = last.y > r.bottom - 8 ? 20 : last.y < r.top + top && b.scrollTop > 0 ? -20 : 0;
      const dx = last.x > r.right - 8 ? 20 : last.x < r.left + GUTTER && b.scrollLeft > 0 ? -20 : 0;
      if (!dy && !dx) return;
      b.scrollBy(dx, dy);
      move(hit(last.x - back, last.y - back));
    }, 50);
    const onMove = (m: PointerEvent): void => {
      last = { x: m.clientX, y: m.clientY };
      move(hit(m.clientX - back, m.clientY - back));
    };
    const up = (): void => {
      clearInterval(timer);
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      end?.();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };

  const pointing = useRef<{ from: number; to: number } | undefined>(undefined);
  useEffect(() => {
    if (!edit) pointing.current = undefined;
  }, [edit]);

  const down = (e: React.PointerEvent): void => {
    if (outside(e.target) || (e.target === input.current && edit)) return;
    const t = e.target as HTMLElement;
    const b = box.current!;
    const rect = b.getBoundingClientRect();
    if (e.clientX - rect.left > b.clientWidth || e.clientY - rect.top > b.clientHeight) return;
    const at = hit(e.clientX, e.clientY);
    const rh = t.closest<HTMLElement>('[data-row]');
    const ch = t.closest<HTMLElement>('[data-col]');
    const corner = t.closest('.sheet-corner');
    if (e.pointerType === 'touch') return;

    if (edit && edit.text.startsWith('=') && !rh && !ch && !corner && e.button === 0) {
      const prev = pointing.current;
      const base = prev && prev.to === edit.text.length ? edit.text.slice(0, prev.from) : edit.text;
      if (/[=(,+\-*/^&<>:]\s*$/u.test(base)) {
        e.preventDefault();
        const put = (to: Pos): void => {
          const text = base + rangeText(span(at, to));
          pointing.current = { from: base.length, to: text.length };
          live.current.onEdit({ ...edit, text });
        };
        put(at);
        drag(e, put);
        return;
      }
    }
    if (edit) p.onCommit(0, 0);
    e.preventDefault();
    focus();
    const whole = (a: Pos, z: Pos): Sel =>
      rh ? { a: { r: a.r, c: 0 }, b: { r: z.r, c: cols - 1 } } : ch ? { a: { r: 0, c: a.c }, b: { r: layout.rows - 1, c: z.c } } : { a, b: z };
    if (e.button === 2) {
      if (!inside(g, rh || !ch ? at.r : g.r0, ch || !rh ? at.c : g.c0) || (rh && g.c1 < cols - 1) || (ch && g.r1 < layout.rows - 1)) p.onSel(whole(at, at));
      return;
    }
    if (corner) return p.onSel({ a: { r: 0, c: 0 }, b: { r: layout.rows - 1, c: cols - 1 } });
    if (t.closest('.sheet-handle')) {
      let to = g;
      setFill(g);
      drag(e, (q) => setFill((to = fillRange(g, q.r, q.c))), () => {
        setFill(undefined);
        if (area(to) > area(g)) live.current.onFill(to);
      }, 8);
      return;
    }
    const a = e.shiftKey ? sel.a : at;
    p.onSel(whole(a, at));
    drag(e, (q) => live.current.onSel(whole(a, q)));
  };

  const resize = (e: React.PointerEvent, c: number): void => {
    e.stopPropagation();
    e.preventDefault();
    const [x0, w0] = [e.clientX, layout.x(c + 1) - layout.x(c)];
    let w = w0;
    const move = (m: PointerEvent): void => {
      w = Math.max(40, Math.min(1200, Math.round(w0 + m.clientX - x0)));
      setSizing({ c, x: layout.x(c) + w });
    };
    const up = (): void => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      setSizing(undefined);
      if (w !== w0) live.current.onWidth(c, w);
      focus();
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const key = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.nativeEvent.isComposing) return;
    const mod = e.metaKey || e.ctrlKey;
    const arrows: Record<string, [number, number]> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const d = arrows[e.key];
    const stop = (): void => {
      e.preventDefault();
      e.stopPropagation();
    };
    if (edit) {
      if (e.key === 'Enter' && !e.altKey) {
        stop();
        keyed.current = true;
        p.onCommit(e.shiftKey ? -1 : 1, 0, mod);
      } else if (e.key === 'Tab') {
        stop();
        keyed.current = true;
        p.onCommit(0, e.shiftKey ? -1 : 1);
      } else if (e.key === 'Escape') {
        stop();
        p.onEdit(undefined);
      } else if (d && edit.fresh && !e.shiftKey) {
        stop();
        keyed.current = true;
        p.onCommit(d[0], d[1]);
      } else e.stopPropagation();
      return;
    }
    const go = (r: number, c: number, extend = false): void => {
      stop();
      keyed.current = true;
      const to = { r: Math.max(0, Math.min(layout.rows - 1, r)), c: Math.max(0, Math.min(cols - 1, c)) };
      p.onSel(extend ? { a: sel.a, b: to } : { a: to, b: to });
    };
    const from = e.shiftKey ? sel.b : sel.a;
    if (d) {
      const [r, c] = mod ? edge(grid.values, from.r, from.c, d[0], d[1], layout.rows, cols) : [from.r + d[0], from.c + d[1]];
      return go(r, c, e.shiftKey);
    }
    const page = Math.max(1, Math.floor((view.h - top) / ROW) - 1);
    switch (e.key) {
      case 'PageDown':
        return go(from.r + page, from.c, e.shiftKey);
      case 'PageUp':
        return go(from.r - page, from.c, e.shiftKey);
      case 'Home':
        return go(mod ? 0 : from.r, 0, e.shiftKey);
      case 'End':
        return go(mod ? Math.max(0, grid.values.length - 1) : from.r, Math.max(0, grid.values.reduce((n, r) => Math.max(n, r.length), 0) - 1), e.shiftKey);
      case 'Tab':
        if ((e.shiftKey && sel.a.c === 0) || (!e.shiftKey && sel.a.c === cols - 1)) return;
        return go(sel.a.r, sel.a.c + (e.shiftKey ? -1 : 1));
      case 'Enter':
      case 'F2':
        stop();
        if (p.editable) p.begin();
        return;
      case 'a':
        if (mod) {
          stop();
          return p.onSel({ a: { r: 0, c: 0 }, b: { r: layout.rows - 1, c: cols - 1 } });
        }
    }
    if (p.onKey(e)) return stop();
    if (p.editable && e.key.length === 1 && !mod && !e.altKey) {
      stop();
      reveal(sel.a);
      p.begin(e.key);
    }
  };

  const r0 = Math.max(frozen, Math.floor(view.y / ROW) + frozen - 8);
  const r1 = Math.min(layout.rows - 1, Math.ceil((view.y + view.h) / ROW) + frozen + 16);
  const c0 = Math.max(0, layout.col(view.x) - 2);
  const c1 = Math.min(cols - 1, layout.col(view.x + view.w + 200) + 2);
  const header = grid.header && (grid.values[0]?.length ?? 0) > 0;

  const lines = useMemo(() => {
    const out: ReactNode[] = [];
    for (let c = c0; c <= c1; c++) out.push(<i key={c} style={{ left: GUTTER + layout.xs[c + 1]! - 1 }} />);
    return out;
  }, [c0, c1, layout]);

  const row = (r: number, y: number): ReactNode => (
    <Row key={r} r={r} c0={c0} c1={c1} top={y} values={grid.values[r]} src={p.source?.[r]} grid={grid} st={st} layout={layout} header={header && r === 0} picked={r >= g.r0 && r <= g.r1} />
  );

  const rect = (q: Range, off: number, lo: number, hi: number): CSSProperties | undefined => {
    const [a, b] = [Math.max(q.r0, lo), Math.min(q.r1, hi)];
    if (a > b) return undefined;
    return { top: off + a * ROW, left: GUTTER + layout.x(q.c0), width: layout.x(q.c1 + 1) - layout.x(q.c0), height: (b - a + 1) * ROW };
  };

  const layer = (off: number, lo: number, hi: number): ReactNode => {
    const put = (q: Range | undefined, cls: string, k?: number, extra?: CSSProperties, kids?: ReactNode): ReactNode => {
      const s = q && rect(q, off, lo, hi);
      return s ? <div key={k ?? cls} className={cls} style={{ ...s, ...extra }}>{kids}</div> : null;
    };
    const at = edit?.at ?? sel.a;
    const here = at.r >= lo && at.r <= hi;
    const multi = area(g) > 1;
    const w = layout.x(at.c + 1) - layout.x(at.c);
    return (
      <>
        {p.marks?.map((m, i) => put(m, `sheet-mark m${i % 4}`, i))}
        {put(p.copied, 'sheet-copied')}
        {multi && put(g, 'sheet-range')}
        {put(span(sel.a), 'sheet-active')}
        {put(fill, 'sheet-filling')}
        {p.editable && !edit && g.r1 >= lo && g.r1 <= hi && g.r1 < layout.rows - 1 && <div className="sheet-handle" style={{ top: off + (g.r1 + 1) * ROW - 4, left: GUTTER + layout.x(g.c1 + 1) - 4 }} />}
        {here && (
          <textarea
            ref={input as Ref<HTMLTextAreaElement>}
            className={`sheet-input${edit ? ' on' : ''}`}
            aria-label={edit ? `Edit ${addr(at.r, at.c)}` : `${addr(at.r, at.c)} ${grid.errors?.[addr(at.r, at.c)] ?? show(cellAt(grid.values, at.r, at.c), st.at(at.r, at.c).format)}`}
            value={edit ? edit.text : ' '}
            spellCheck={false}
            autoComplete="off"
            autoCapitalize="off"
            rows={1}
            style={{ top: off + at.r * ROW, left: GUTTER + layout.x(at.c), width: edit ? Math.max(w, Math.min(600, edit.text.length * 7.5 + 24)) : w, height: edit ? Math.max(ROW, edit.text.split('\n').length * 18 + 10) : ROW }}
            onFocus={(e) => !live.current.edit && e.currentTarget.select()}
            onChange={(e) => {
              if (edit) p.onEdit({ ...edit, text: e.target.value });
              else if (p.editable) p.begin(e.target.value.trim());
            }}
            onKeyDown={key}
            onCopy={(e) => {
              if (edit) return;
              e.preventDefault();
              const t = p.onCopy(false);
              if (t !== undefined) e.clipboardData.setData('text/plain', t);
            }}
            onCut={(e) => {
              if (edit) return;
              e.preventDefault();
              const t = p.onCopy(true);
              if (t !== undefined) e.clipboardData.setData('text/plain', t);
            }}
            onPaste={(e) => {
              if (edit) return;
              e.preventDefault();
              p.onPaste(e.clipboardData.getData('text/plain'));
            }}
          />
        )}
      </>
    );
  };

  // Moving between frozen and scrolling rows remounts the input.
  const inTop = (edit?.at ?? sel.a).r < frozen;
  const had = useRef(false);
  useEffect(() => {
    const b = box.current!;
    const on = (): void => void (had.current = true);
    const off = (e: FocusEvent): void => {
      if (e.relatedTarget && !b.contains(e.relatedTarget as Node)) had.current = false;
    };
    const away = (e: PointerEvent): void => {
      if (!b.contains(e.target as Node) || outside(e.target)) had.current = false;
    };
    b.addEventListener('focusin', on);
    b.addEventListener('focusout', off);
    window.addEventListener('pointerdown', away, true);
    return () => {
      b.removeEventListener('focusin', on);
      b.removeEventListener('focusout', off);
      window.removeEventListener('pointerdown', away, true);
    };
  }, []);
  useLayoutEffect(() => {
    if (had.current && document.activeElement === document.body && live.current.edit?.where !== 'bar') focus();
  }, [inTop, focus]);
  useLayoutEffect(() => {
    if (!edit && document.activeElement === input.current) input.current?.select();
  }, [edit, sel]);

  const body: ReactNode[] = [];
  for (let r = r0; r <= r1; r++) body.push(row(r, r * ROW));
  const height = layout.rows * ROW;

  return (
    <div
      ref={box}
      className={`sheet-grid${p.editable ? '' : ' ro'}`}
      role="grid"
      aria-label={p.label}
      aria-rowcount={layout.rows}
      aria-colcount={cols}
      aria-readonly={!p.editable}
      onScroll={measure}
      onPointerDown={down}
      onPointerUp={(e) => {
        if (e.pointerType !== 'touch' || outside(e.target)) return;
        const at = hit(e.clientX, e.clientY);
        if (edit) p.onCommit(0, 0);
        else if (at.r === sel.a.r && at.c === sel.a.c && p.editable) return p.begin();
        p.onSel({ a: at, b: at });
      }}
      onMouseDown={(e) => {
        if (!outside(e.target) && !(edit && e.target === input.current)) e.preventDefault();
      }}
      onDoubleClick={(e) => {
        const t = e.target as HTMLElement;
        if (outside(t) || edit || t.closest('[data-row],[data-col],.sheet-corner')) return;
        if (p.editable) p.begin();
      }}
      onContextMenu={(e) => {
        const t = e.target as HTMLElement;
        if (outside(t) || (edit && t === input.current)) return;
        e.preventDefault();
        p.onMenu(e.clientX, e.clientY, t.closest('[data-row]') ? 'row' : t.closest('[data-col]') ? 'col' : 'cell');
      }}
    >
      <div className="sheet-content" style={{ width: GUTTER + width, height: HEAD + height }}>
        <div className={`sheet-top${frozen ? ' frozen' : ''}`} style={{ height: top }}>
          <div className="sheet-heads" role="row">
            <div className="sheet-corner" />
            {Array.from({ length: c1 - c0 + 1 }, (_, i) => c0 + i).map((c) => (
              <div key={c} role="columnheader" data-col={c} className={`sheet-ch${c >= g.c0 && c <= g.c1 ? ' on' : ''}`} style={{ left: GUTTER + layout.xs[c]!, width: layout.xs[c + 1]! - layout.xs[c]! }}>
                {colName(c)}
                {p.editable && (
                  <span
                    className="sheet-size"
                    onPointerDown={(e) => resize(e, c)}
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      p.onWidth(c, undefined);
                    }}
                  />
                )}
              </div>
            ))}
          </div>
          {frozen > 0 && <div className="sheet-lines" style={{ top: HEAD }}>{lines}</div>}
          {Array.from({ length: frozen }, (_, r) => row(r, HEAD + r * ROW))}
          {layer(HEAD, 0, frozen - 1)}
        </div>
        <div className="sheet-body" style={{ height, marginTop: -frozen * ROW }}>
          <div className="sheet-lines">{lines}</div>
          {body}
          {layer(0, frozen, layout.rows - 1)}
          {sizing && <div className="sheet-guide" style={{ left: GUTTER + sizing.x, top: view.y, height: view.h + 400 }} />}
          {p.overlay}
        </div>
      </div>
    </div>
  );
}
