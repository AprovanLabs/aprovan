// The Chart block, drawn as SVG.
import { useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { format } from '../values.js';
import { chartOf } from '../widgetdef/chart.js';
import type { BlockProps } from './context.js';
import { Muted } from './parts.js';
import { Titled, useWidgetContext } from './placed.js';

const COLORS = ['#2563eb', '#0d9488', '#d97706', '#9333ea', '#e11d48', '#65a30d', '#0891b2', '#71717a'];

function ticks(lo: number, hi: number): number[] {
  if (lo === hi) hi = lo + 1;
  const raw = (hi - lo) / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw)!;
  const out: number[] = [];
  const start = Math.floor(lo / step);
  for (let i = start; i * step < hi + step * 0.999 && out.length < 12; i++)
    out.push(Number((i * step).toPrecision(12)));
  return out;
}

function short(n: number, how: string, top: number): string {
  if (how === 'percent' || how === 'ratio') return format(n, how).replace('.0', '');
  const a = Math.abs(n);
  const [d, u] = a >= 1e9 ? [1e9, 'B'] : a >= 1e6 ? [1e6, 'M'] : top >= 1e4 ? [1e3, 'k'] : [1, ''];
  const v = `${Number((a / d).toFixed(2)).toLocaleString('en-US')}${u}`;
  return `${n < 0 ? '-' : ''}${how === 'usd' ? '$' : ''}${v}`;
}

function Chart({ props, children, scope, block }: BlockProps): ReactNode {
  const c = useMemo(() => chartOf(props), [props]);
  const ctx = useWidgetContext();
  const titled = useContext(Titled);
  const box = useRef<HTMLElement>(null);
  const [size, setSize] = useState({ w: 0, k: 1 });
  const [hover, setHover] = useState<number | null>(null);
  const all = c.series.flatMap((s) => s.values.filter((v): v is number => v !== null));
  const drawn = c.labels.length > 0 && all.length > 0;
  const room = ctx?.layout === 'box' ? ctx.height : ctx?.maxHeight;

  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      const w = Math.round(el.clientWidth);
      // Larger type, as on a slide, enlarges the whole chart.
      const k = Math.round(Math.min(2, Math.max(1, parseFloat(getComputedStyle(el).fontSize) / 16)) * 10) / 10 || 1;
      if (w) setSize((s) => (s.w === w && s.k === k ? s : { w, k }));
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [drawn]);

  if (!drawn) {
    if (scope?.data?.waiting) return <Muted>Loading…</Muted>;
    return children ?? <Muted>Nothing to chart yet.</Muted>;
  }
  const name = c.title || block.label || '';
  const title = titled ? '' : name;
  const legend = c.series.length > 1;
  const k = size.k;
  const W = Math.max(160, (size.w || ctx?.width || 600) / k);
  const fit = room ? Math.max(100, (room - 16) / k - (title ? 30 : 0) - (legend ? 26 : 0)) : Infinity;
  const H = Math.round(ctx?.layout === 'box' && room ? fit : Math.min(fit, 300, Math.max(200, W * 0.45)));
  let lo = Math.min(...all);
  let hi = Math.max(...all);
  if (c.kind !== 'line') {
    lo = Math.min(0, lo);
    hi = Math.max(0, hi);
  }
  const marks = ticks(lo, hi);
  lo = marks[0]!;
  hi = marks[marks.length - 1]!;
  const left = 14 + Math.max(...marks.map((m) => short(m, c.format, Math.max(hi, -lo)).length)) * 6.5;
  const right = 12;
  const top = 10;
  const bottom = 26;
  const pw = W - left - right;
  const ph = H - top - bottom;
  const n = c.labels.length;
  const band = pw / n;
  const X = (i: number): number => left + band * (i + 0.5);
  const Y = (v: number): number => top + ph - ((v - lo) / (hi - lo)) * ph;
  const longest = Math.min(14, Math.max(...c.labels.map((l) => l.length)));
  const every = Math.max(1, Math.ceil((longest * 6.5 + 10) / band));
  const clip = (l: string): string => (l.length > 14 ? `${l.slice(0, 13)}…` : l);
  const base = Y(Math.max(lo, Math.min(hi, 0)));
  const group = Math.min(band * 0.72, 56 * c.series.length);
  const bar = group / c.series.length;

  const path = (vals: (number | null)[]): { line: string; area: string } => {
    let line = '';
    let area = '';
    let run: [number, number][] = [];
    const end = (): void => {
      if (!run.length) return;
      const d = run.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join('');
      line += d;
      area += `${d}L${run[run.length - 1]![0].toFixed(1)},${base}L${run[0]![0].toFixed(1)},${base}Z`;
      run = [];
    };
    vals.forEach((v, i) => (v === null ? end() : run.push([X(i), Y(v)])));
    end();
    return { line, area };
  };

  return (
    <figure ref={box} className="docs-chart" style={k > 1 ? ({ '--chart-scale': k } as CSSProperties) : undefined}>
      {title && <figcaption>{title}</figcaption>}
      <div className="docs-chart-plot">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          width="100%"
          height={Math.round(H * k)}
          role="img"
          aria-label={`${name || `${c.kind} chart`}: ${c.series.map((s) => s.name).join(', ')} by ${c.x}`}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            const i = Math.floor((((e.clientX - r.left) / r.width) * W - left) / band);
            setHover(i >= 0 && i < n ? i : null);
          }}
          onPointerLeave={() => setHover(null)}
        >
          {hover !== null && <rect className="docs-chart-hover" x={left + band * hover} y={top} width={band} height={ph} />}
          {marks.map((m) => (
            <g key={m}>
              <line className={m === 0 ? 'zero' : ''} x1={left} x2={W - right} y1={Y(m)} y2={Y(m)} />
              <text x={left - 8} y={Y(m)} dy="0.32em" textAnchor="end">{short(m, c.format, Math.max(hi, -lo))}</text>
            </g>
          ))}
          {c.labels.map((l, i) =>
            i % every === 0 ? (
              <text key={i} x={X(i)} y={H - 8} textAnchor="middle">{clip(l)}</text>
            ) : null,
          )}
          {c.series.map((s, j) => {
            const color = COLORS[j % COLORS.length];
            if (c.kind === 'bar')
              return (
                <g key={j} fill={color}>
                  {s.values.map((v, i) =>
                    v === null ? null : (
                      <rect
                        key={i}
                        x={X(i) - group / 2 + bar * j + (bar > 6 ? 1 : 0)}
                        width={Math.max(1, bar - (bar > 6 ? 2 : 0))}
                        y={Math.min(Y(v), base)}
                        height={Math.max(1, Math.abs(Y(v) - base))}
                        rx={Math.min(3, bar / 4)}
                      />
                    ),
                  )}
                </g>
              );
            const p = path(s.values);
            return (
              <g key={j}>
                {c.kind === 'area' && <path d={p.area} fill={color} opacity={0.15} />}
                <path d={p.line} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
                {s.values.map((v, i) =>
                  v !== null && (n <= 24 || hover === i) ? <circle key={i} cx={X(i)} cy={Y(v)} r={hover === i ? 4.5 : 3} fill={color} /> : null,
                )}
              </g>
            );
          })}
        </svg>
        {hover !== null && hover < n && (
          <div
            className="docs-chart-tip"
            style={X(hover) > W / 2 ? { right: `${((W - X(hover) + 10) / W) * 100}%` } : { left: `${((X(hover) + 10) / W) * 100}%` }}
          >
            <b>{c.labels[hover]}</b>
            {c.series.map((s, j) => (
              <span key={j}>
                <i style={{ background: COLORS[j % COLORS.length] }} />
                {s.name}
                <em>{format(s.values[hover], c.format)}</em>
              </span>
            ))}
          </div>
        )}
      </div>
      {legend && (
        <div className="docs-chart-legend">
          {c.series.map((s, j) => (
            <span key={j}>
              <i style={{ background: COLORS[j % COLORS.length] }} />
              {s.name}
            </span>
          ))}
        </div>
      )}
    </figure>
  );
}

export const CHART_VIEWS: Record<string, (p: BlockProps) => ReactNode> = { Chart };
