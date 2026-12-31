// Lines up two sequences of pieces and puts chosen changes back.
import { align, gaps } from '../align.js';
import type { Span } from '../types.js';
import type { Draft } from './types.js';

export const MAX_HUNKS = 200;

/** A stretch of both sequences. Without `owner` it is unchanged. */
export interface Slot {
  /** Items [from, to) of the earlier sequence. */
  a: [number, number];
  /** Items [from, to) of the later sequence. */
  b: [number, number];
  owner?: Draft;
  /** The text to use in place of either side. */
  mixed?: (chosen: Set<Draft>) => string;
}

export interface Segment extends Span {
  text: string;
}

export interface Sequence {
  source: string;
  items: Segment[];
  /** Where the sequence starts and ends in its source. */
  start: number;
  end: number;
}

export const sequence = (
  source: string,
  spans: Span[],
  start = 0,
  end = source.length,
): Sequence => ({
  source,
  items: spans.map((s) => ({
    start: s.start,
    end: s.end,
    text: source.slice(s.start, s.end),
  })),
  start,
  end,
});

/** Where items [from, to) sit, or the point they would sit at. */
export function spanOf(s: Sequence, [from, to]: [number, number]): Span {
  if (to > from)
    return { start: s.items[from]!.start, end: s.items[to - 1]!.end };
  const at = s.items[from]?.start ?? s.items[from - 1]?.end ?? s.start;
  return { start: at, end: at };
}

export const textIn = (s: Sequence, r: [number, number]): string => {
  const { start, end } = spanOf(s, r);
  return s.source.slice(start, end);
};

const MAX_CELLS = 2500;
const WINDOW = 6;

/**
 * Pairs items of two replaced stretches in order. `score` is 0 for items
 * that can't be the same thing.
 */
export function pair(
  n: number,
  m: number,
  score: (i: number, j: number) => number,
  budget: { left: number },
): [number, number][] {
  const out: [number, number][] = [];
  if (!n || !m || budget.left <= 0) return out;
  if (n * m > MAX_CELLS || n * m > budget.left) {
    let j = 0;
    for (let i = 0; i < n && j < m && budget.left > 0; i++)
      for (let k = j; k < Math.min(m, j + WINDOW); k++) {
        budget.left--;
        if (score(i, k) > 0) {
          out.push([i, k]);
          j = k + 1;
          break;
        }
      }
    return out;
  }
  budget.left -= n * m;
  const w = m + 1;
  const best = new Float64Array((n + 1) * w);
  const own = new Float64Array(n * m);
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) {
      const s = (own[i * m + j] = score(i, j));
      best[i * w + j] = Math.max(
        best[(i + 1) * w + j]!,
        best[i * w + j + 1]!,
        s > 0 ? s + best[(i + 1) * w + j + 1]! : 0,
      );
    }
  for (let i = 0, j = 0; i < n && j < m; ) {
    const s = own[i * m + j]!;
    const here = best[i * w + j]!;
    if (s > 0 && here === s + best[(i + 1) * w + j + 1]!) {
      out.push([i++, j++]);
    } else if (here === best[(i + 1) * w + j]) i++;
    else j++;
  }
  return out;
}

/** Walks an alignment: unchanged runs and the stretches between them. */
export function walkGaps(
  a: readonly string[],
  b: readonly string[],
  same: (a: [number, number], b: [number, number]) => void,
  changed: (a: [number, number], b: [number, number]) => void,
): void {
  let [i, j] = [0, 0];
  for (const g of gaps(align(a, b), b.length)) {
    if (g.from > i) same([i, g.from], [j, g.start]);
    changed([g.from, g.to], [g.start, g.end]);
    [i, j] = [g.to, g.end];
  }
  if (i < a.length) same([i, a.length], [j, b.length]);
}

interface Taken {
  /** Index in each sequence, when the text came from there. */
  a?: number;
  b?: number;
  text: string;
}

/**
 * Writes the later sequence with chosen slots put back. `join` supplies
 * the gap between two items that weren't neighbors in either version.
 */
export function assemble(
  before: Sequence,
  after: Sequence,
  slots: Slot[],
  chosen: Set<Draft>,
  join: (prev: string, next: string, near: string | undefined) => string,
): string {
  const taken: Taken[] = [];
  const take = (s: Sequence, [from, to]: [number, number], side: 'a' | 'b') => {
    for (let i = from; i < to; i++)
      taken.push({ [side]: i, text: s.items[i]!.text });
  };
  for (const s of slots) {
    if (s.mixed) {
      const text = s.mixed(chosen);
      if (text) taken.push({ a: s.a[0], b: s.b[0], text });
    } else if (!s.owner)
      for (let k = 0; k < s.b[1] - s.b[0]; k++)
        taken.push({
          a: s.a[0] + k,
          b: s.b[0] + k,
          text: after.items[s.b[0] + k]!.text,
        });
    else if (chosen.has(s.owner)) take(before, s.a, 'a');
    else take(after, s.b, 'b');
  }
  const gap = (s: Sequence, i: number): string =>
    s.source.slice(s.items[i]!.end, s.items[i + 1]!.start);
  const lead = (s: Sequence): string =>
    s.source.slice(s.start, s.items[0]?.start ?? s.end);
  const tail = (s: Sequence): string =>
    s.items.length ? s.source.slice(s.items.at(-1)!.end, s.end) : '';

  if (!taken.length) return after.items.length ? '' : lead(after);
  const first = taken[0]!;
  let out =
    first.b === 0 || (first.a !== 0 && after.items.length)
      ? lead(after)
      : lead(before);
  taken.forEach((t, k) => {
    const p = taken[k - 1];
    if (p) {
      if (p.b !== undefined && t.b === p.b + 1) out += gap(after, p.b);
      else if (p.a !== undefined && t.a === p.a + 1) out += gap(before, p.a);
      else {
        const near =
          p.b !== undefined && p.b + 1 < after.items.length
            ? gap(after, p.b)
            : p.a !== undefined && p.a + 1 < before.items.length
              ? gap(before, p.a)
              : t.a !== undefined && t.a > 0
                ? gap(before, t.a - 1)
                : t.b !== undefined && t.b > 0
                  ? gap(after, t.b - 1)
                  : undefined;
        out += join(p.text, t.text, near);
      }
    }
    out += t.text;
  });
  const last = taken.at(-1)!;
  if (last.b === after.items.length - 1) out += tail(after);
  else if (last.a === before.items.length - 1) out += tail(before);
  else out += after.items.length ? tail(after) : tail(before);
  return out;
}
