// The meaning of a Chart block, shared by its view and plain output.
import { isProps, own, type Json, type Props } from '../json.js';
import { lookup, toList, toNumber, toText } from '../values.js';

export type ChartKind = 'bar' | 'line' | 'area';

export interface ChartData {
  kind: ChartKind;
  title: string;
  format: string;
  /** Name of the field along the bottom. */
  x: string;
  labels: string[];
  series: { name: string; values: (number | null)[] }[];
}

const MAX = 500;
const MAX_SERIES = 8;
const at = (r: Props, k: string): Json | undefined => own(r, k) ?? lookup(r, k);

export function chartOf(p: Props): ChartData {
  const kind = own(p, 'kind');
  const items = own(p, 'items');
  const list = Array.isArray(items) && items.every((r) => !isProps(r) && toNumber(r) === undefined) ? [] : items;
  const rows = (Array.isArray(list) ? list : [])
    .slice(0, MAX)
    .map((r, i): Props => (isProps(r) ? r : { '#': String(i + 1), value: r }));
  const keys = [...new Set(rows.slice(0, 50).flatMap((r) => Object.keys(r)))];
  const numeric = (k: string): boolean => rows.some((r) => toNumber(at(r, k)) !== undefined);
  const x = toText(own(p, 'x')) || (keys.find((k) => !numeric(k)) ?? keys[0] ?? '');
  const given = toList(own(p, 'y')).map(toText).filter(Boolean);
  const ys = (given.length ? given : keys.filter((k) => k !== x && numeric(k))).slice(0, MAX_SERIES);
  return {
    kind: kind === 'line' || kind === 'area' ? kind : 'bar',
    title: toText(own(p, 'title')),
    format: toText(own(p, 'format')) || 'number',
    x,
    labels: rows.map((r, i) => (x ? toText(at(r, x)) : String(i + 1))),
    series: ys.map((name) => ({ name, values: rows.map((r) => toNumber(at(r, name)) ?? null) })),
  };
}
