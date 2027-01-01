// A1 addresses and the references inside formulas. Rows and columns here
// count from 0.

export const MAX_ROW = 1_048_576;
export const MAX_COL = 16_384;

export interface Pos {
  r: number;
  c: number;
}

/** An inclusive rectangle of cells. */
export interface Range {
  r0: number;
  c0: number;
  r1: number;
  c1: number;
}

export function colName(c: number): string {
  let s = '';
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26))
    s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

export function colIndex(name: string): number | undefined {
  if (!/^[A-Za-z]{1,3}$/u.test(name)) return undefined;
  let n = 0;
  for (const ch of name.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;
  return n <= MAX_COL ? n - 1 : undefined;
}

export const addr = (r: number, c: number): string => `${colName(c)}${r + 1}`;

export function parseAddr(s: string): Pos | undefined {
  const m = /^\$?([A-Za-z]{1,3})\$?([1-9]\d{0,6})$/u.exec(s.trim());
  if (!m) return undefined;
  const c = colIndex(m[1]!);
  const r = Number(m[2]) - 1;
  return c === undefined || r >= MAX_ROW ? undefined : { r, c };
}

export const span = (a: Pos, b: Pos = a): Range => ({
  r0: Math.min(a.r, b.r),
  c0: Math.min(a.c, b.c),
  r1: Math.max(a.r, b.r),
  c1: Math.max(a.c, b.c),
});

export const rangeText = (g: Range): string =>
  g.r0 === g.r1 && g.c0 === g.c1
    ? addr(g.r0, g.c0)
    : `${addr(g.r0, g.c0)}:${addr(g.r1, g.c1)}`;

export const absText = (g: Range): string => {
  const one = (r: number, c: number): string => `$${colName(c)}$${r + 1}`;
  return g.r0 === g.r1 && g.c0 === g.c1
    ? one(g.r0, g.c0)
    : `${one(g.r0, g.c0)}:${one(g.r1, g.c1)}`;
};

export const inside = (g: Range, r: number, c: number): boolean =>
  r >= g.r0 && r <= g.r1 && c >= g.c0 && c <= g.c1;

export const area = (g: Range): number => (g.r1 - g.r0 + 1) * (g.c1 - g.c0 + 1);

/** `A1`, `A1:C9`, `A:C`, or `2:5`. */
export function parseRange(s: string): Range | undefined {
  const t = s.trim();
  const [a, b, more] = t.split(':');
  if (more !== undefined || a === undefined) return undefined;
  if (b === undefined) {
    const p = parseAddr(a);
    return p && span(p);
  }
  const [p, q] = [parseAddr(a), parseAddr(b)];
  if (p && q) return span(p, q);
  const [x, y] = [a.replace(/^\$/u, ''), b.replace(/^\$/u, '')];
  const [c0, c1] = [colIndex(x), colIndex(y)];
  if (c0 !== undefined && c1 !== undefined)
    return span({ r: 0, c: c0 }, { r: MAX_ROW - 1, c: c1 });
  if (/^[1-9]\d{0,6}$/u.test(x) && /^[1-9]\d{0,6}$/u.test(y)) {
    const [r0, r1] = [Number(x) - 1, Number(y) - 1];
    if (r0 < MAX_ROW && r1 < MAX_ROW)
      return span({ r: r0, c: 0 }, { r: r1, c: MAX_COL - 1 });
  }
  return undefined;
}

/** A tab title as a formula writes it. */
export function quoteTab(title: string): string {
  return /^[A-Za-z_][A-Za-z0-9_]*$/u.test(title) &&
    !parseAddr(title) &&
    !/^R\d*C\d*$/iu.test(title) &&
    !/^(?:true|false)$/iu.test(title)
    ? title
    : `'${title.replace(/'/gu, "''")}'`;
}

const unquote = (s: string): string =>
  s.startsWith("'") ? s.slice(1, -1).replace(/''/gu, "'") : s;

/** `Tab!A1:B2` split in two. */
export function parseTarget(s: string): { tab?: string; range: Range } | undefined {
  const t = s.trim().replace(/^=/u, '');
  const at = t.lastIndexOf('!');
  if (at < 0) {
    const range = parseRange(t);
    return range && { range };
  }
  const range = parseRange(t.slice(at + 1));
  const tab = unquote(t.slice(0, at).trim());
  return range && tab ? { tab, range } : undefined;
}

// ---- Scanning formulas ----

export interface End {
  r?: number;
  c?: number;
  fr?: boolean;
  fc?: boolean;
}

export interface FormulaRef {
  start: number;
  end: number;
  /** The tab as written, without quotes. */
  tab?: string;
  /** The written prefix including `!`. */
  prefix: string;
  a: End;
  b?: End;
}

const WORD = /[\p{L}\p{N}_.\\]/u;

function endOf(s: string): End | undefined {
  const m = /^(\$?)([A-Za-z]{1,3})?(\$?)(\d{1,7})?$/u.exec(s);
  if (!m || (!m[2] && !m[4])) return undefined;
  const e: End = {};
  if (m[2]) {
    const c = colIndex(m[2]);
    if (c === undefined) return undefined;
    e.c = c;
    e.fc = m[1] === '$';
  }
  if (m[4]) {
    const r = Number(m[4]) - 1;
    if (r < 0 || r >= MAX_ROW) return undefined;
    e.r = r;
    e.fr = (m[2] ? m[3] : m[1] || m[3]) === '$';
  } else if (m[3]) return undefined;
  return e;
}

const endText = (e: End): string =>
  (e.c === undefined ? '' : `${e.fc ? '$' : ''}${colName(e.c)}`) +
  (e.r === undefined ? '' : `${e.fr ? '$' : ''}${e.r + 1}`);

export const refText = (x: Pick<FormulaRef, 'prefix' | 'a' | 'b'>): string =>
  x.prefix + endText(x.a) + (x.b ? `:${endText(x.b)}` : '');

const kindOfEnd = (e: End): number => (e.r === undefined ? 1 : e.c === undefined ? 2 : 0);

interface Scan {
  refs: FormulaRef[];
  problem?: string;
}

function scan(f: string): Scan {
  const refs: FormulaRef[] = [];
  let depth = 0;
  let deepest = 0;
  let ops = 0;
  let problem: string | undefined;
  const word = (i: number): number => {
    let j = i;
    while (j < f.length && (WORD.test(f[j]!) || f[j] === '$')) j++;
    return j;
  };
  const body = (start: number, i: number, tab?: string): number => {
    const j = word(i);
    const a = endOf(f.slice(i, j));
    const prefix = f.slice(start, i);
    const base = { start, prefix, ...(tab === undefined ? {} : { tab }) };
    if (a && f[j] === ':') {
      const k = word(j + 1);
      const b = endOf(f.slice(j + 1, k));
      if (b && kindOfEnd(a) === kindOfEnd(b) && f[k] !== '(' && f[k] !== '!') {
        refs.push({ ...base, end: k, a, b });
        return k;
      }
    }
    if (a && kindOfEnd(a) === 0 && f[j] !== '(') refs.push({ ...base, end: j, a });
    return j;
  };
  for (let i = 0; i < f.length; ) {
    const ch = f[i]!;
    if (ch === '"') {
      let j = i + 1;
      for (; j < f.length; j++)
        if (f[j] === '"') {
          if (f[j + 1] === '"') j++;
          else break;
        }
      if (j >= f.length) return { refs, problem: 'has an unclosed quote' };
      i = j + 1;
    } else if (ch === "'") {
      let j = i + 1;
      for (; j < f.length; j++)
        if (f[j] === "'") {
          if (f[j + 1] === "'") j++;
          else break;
        }
      if (j >= f.length) return { refs, problem: 'has an unclosed quote' };
      const tab = unquote(f.slice(i, j + 1));
      if (/[[\]]/u.test(tab)) problem ??= 'refers to another workbook. Use data instead';
      i = f[j + 1] === '!' ? body(i, j + 2, tab) : j + 1;
    } else if (ch === '#') {
      const m = /^#[A-Za-z0-9/_]+[!?]?/u.exec(f.slice(i, i + 12));
      i += m ? m[0].length : 1;
    } else if (ch === '[') {
      problem ??= 'refers to another workbook or a table. Use data instead';
      i++;
    } else if (WORD.test(ch) || ch === '$') {
      const j = word(i);
      if (f[j] === '!') i = body(i, j + 1, f.slice(i, j));
      else if (/^\d/u.test(ch) && f[j] !== ':') {
        // Numbers such as 1.5E-3.
        i = /[eE]$/u.test(f.slice(i, j)) && /[+-]/u.test(f[j] ?? '') ? word(j + 1) : j;
      } else i = body(i, i);
      ops++;
    } else {
      if (ch === '(' || ch === '{') deepest = Math.max(deepest, ++depth);
      else if (ch === ')' || ch === '}') {
        if (--depth < 0) return { refs, problem: 'has an unmatched parenthesis' };
      } else if ('+-*/^&=<>,'.includes(ch)) ops++;
      i++;
    }
  }
  if (depth > 0) return { refs, problem: 'has an unclosed parenthesis' };
  if (deepest > 64) problem ??= 'nests more than 64 levels deep';
  if (ops > 1000) problem ??= 'is too complex';
  return { refs, ...(problem ? { problem } : {}) };
}

export const MAX_FORMULA = 8192;

/** Why a formula can't be used, as the end of a sentence. */
export function formulaProblem(f: string): string | undefined {
  if (f.length > MAX_FORMULA) return `is longer than ${MAX_FORMULA} characters`;
  if (!f.slice(1).trim()) return 'is empty';
  return scan(f).problem;
}

export const formulaRefs = (f: string): FormulaRef[] => scan(f).refs;

/** Rewrites each reference. `null` turns one into `#REF!`. */
export function mapRefs(
  f: string,
  to: (x: FormulaRef) => Pick<FormulaRef, 'prefix' | 'a' | 'b'> | null | undefined,
): string {
  let out = '';
  let at = 0;
  for (const x of formulaRefs(f)) {
    const y = to(x);
    if (y === undefined) continue;
    out += f.slice(at, x.start) + (y === null ? '#REF!' : refText(y));
    at = x.end;
  }
  return out + f.slice(at);
}

export const sameTab = (a: string, b: string): boolean =>
  a.toLowerCase() === b.toLowerCase();

export const renameIn = (f: string, from: string, to: string): string =>
  mapRefs(f, (x) =>
    x.tab !== undefined && sameTab(x.tab, from)
      ? { ...x, prefix: `${quoteTab(to)}!` }
      : undefined,
  );

/** Moves the relative references of a formula copied elsewhere. */
export function shiftFormula(f: string, dr: number, dc: number): string {
  const move = (e: End): End | undefined => {
    const r = e.r === undefined || e.fr ? e.r : e.r + dr;
    const c = e.c === undefined || e.fc ? e.c : e.c + dc;
    if ((r !== undefined && (r < 0 || r >= MAX_ROW)) || (c !== undefined && (c < 0 || c >= MAX_COL)))
      return undefined;
    return { ...e, ...(r === undefined ? {} : { r }), ...(c === undefined ? {} : { c }) };
  };
  return mapRefs(f, (x) => {
    const a = move(x.a);
    const b = x.b && move(x.b);
    return !a || (x.b && !b) ? null : { prefix: x.prefix, a, ...(b ? { b } : {}) };
  });
}

export interface Reshape {
  axis: 'row' | 'col';
  at: number;
  /** Positive inserts, negative deletes. */
  n: number;
}

/** Where one index lands, or undefined when deleted. */
export function moved(i: number, s: Reshape): number | undefined {
  if (i < s.at) return i;
  if (s.n > 0) return i + s.n;
  return i < s.at - s.n ? undefined : i + s.n;
}

/** Where an interval lands, or undefined when all of it is deleted. */
export function movedSpan(lo: number, hi: number, s: Reshape): [number, number] | undefined {
  if (s.n > 0) return [lo >= s.at ? lo + s.n : lo, hi >= s.at ? hi + s.n : hi];
  const end = s.at - s.n;
  if (lo >= s.at && hi < end) return undefined;
  return [
    lo < s.at ? lo : lo < end ? s.at : lo + s.n,
    hi < s.at ? hi : hi < end ? s.at - 1 : hi + s.n,
  ];
}

export function movedRange(g: Range, s: Reshape): Range | undefined {
  if (s.axis === 'row') {
    if (g.r0 === 0 && g.r1 === MAX_ROW - 1) return g;
    const m = movedSpan(g.r0, g.r1, s);
    return m && { ...g, r0: m[0], r1: Math.min(m[1], MAX_ROW - 1) };
  }
  if (g.c0 === 0 && g.c1 === MAX_COL - 1) return g;
  const m = movedSpan(g.c0, g.c1, s);
  return m && { ...g, c0: m[0], c1: Math.min(m[1], MAX_COL - 1) };
}

/** A target written in its original form after a reshape. */
export function targetText(tab: string | undefined, g: Range, abs = true): string {
  const d = abs ? '$' : '';
  const body =
    g.r0 === 0 && g.r1 === MAX_ROW - 1
      ? `${d}${colName(g.c0)}:${d}${colName(g.c1)}`
      : g.c0 === 0 && g.c1 === MAX_COL - 1
        ? `${d}${g.r0 + 1}:${d}${g.r1 + 1}`
        : abs
          ? absText(g)
          : rangeText(g);
  return tab === undefined ? body : `${quoteTab(tab)}!${body}`;
}

/** Rewrites references after rows or columns of tab `target` moved. */
export function reshapeFormula(f: string, here: string, target: string, s: Reshape): string {
  return mapRefs(f, (x) => {
    if (!sameTab(x.tab ?? here, target)) return undefined;
    const k = s.axis === 'row' ? 'r' : 'c';
    const max = (s.axis === 'row' ? MAX_ROW : MAX_COL) - 1;
    const a = x.a[k];
    if (a === undefined) return undefined;
    if (!x.b) {
      const m = moved(a, s);
      return m === undefined || m > max ? null : { ...x, a: { ...x.a, [k]: m } };
    }
    const b = x.b[k]!;
    const m = movedSpan(Math.min(a, b), Math.max(a, b), s);
    if (!m || m[0] > max) return null;
    const [lo, hi] = [m[0], Math.min(m[1], max)];
    return { ...x, a: { ...x.a, [k]: a <= b ? lo : hi }, b: { ...x.b, [k]: a <= b ? hi : lo } };
  });
}
