// Aligns two sequences. The cost is bounded.

const MAX_EDITS = 2000;

/** For each item of `a`, the index of its match in `b`, or -1. */
export function align(
  a: readonly string[],
  b: readonly string[],
  limit = MAX_EDITS,
): Int32Array {
  const out = new Int32Array(a.length).fill(-1);
  let lo = 0;
  while (lo < a.length && lo < b.length && a[lo] === b[lo]) {
    out[lo] = lo;
    lo++;
  }
  let n = a.length - lo;
  let m = b.length - lo;
  while (n > 0 && m > 0 && a[lo + n - 1] === b[lo + m - 1]) {
    n--;
    m--;
    out[lo + n] = lo + m;
  }
  if (!n || !m) return out;

  const max = Math.min(n + m, limit);
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  let found = -1;
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x =
        k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!)
          ? v[off + k + 1]!
          : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[lo + x] === b[lo + y]) {
        x++;
        y++;
      }
      v[off + x - y] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
  }
  // Past the limit the middle counts as replaced whole.
  if (found < 0) return out;
  let x = n;
  let y = m;
  for (let d = found; d > 0; d--) {
    const t = trace[d]!;
    const at = (k: number): number => t[k + d + 1]!;
    const k = x - y;
    const down = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const pk = down ? k + 1 : k - 1;
    const px = at(pk);
    const py = px - pk;
    while (x > px && y > py) {
      x--;
      y--;
      out[lo + x] = lo + y;
    }
    x = px;
    y = py;
  }
  while (x > 0 && y > 0) {
    x--;
    y--;
    out[lo + x] = lo + y;
  }
  return out;
}

/** Items `from`..`to` of the first sequence became `start`..`end`. */
export interface Gap {
  from: number;
  to: number;
  start: number;
  end: number;
}

export function gaps(map: Int32Array, length: number): Gap[] {
  const out: Gap[] = [];
  let i = 0;
  let j = 0;
  while (i < map.length || j < length) {
    if (i < map.length && map[i] === j) {
      i++;
      j++;
      continue;
    }
    const from = i;
    const start = j;
    while (i < map.length && map[i]! < 0) i++;
    j = i < map.length ? map[i]! : length;
    out.push({ from, to: i, start, end: j });
  }
  return out;
}

/** Lines, each with its line break. */
export const lines = (s: string): string[] =>
  s.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/gu) ?? [];
