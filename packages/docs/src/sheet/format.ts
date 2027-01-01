// How cells are shown, and how typed text becomes a cell.
import { format as coreFormat, FORMATS } from '../values.js';
import { asText, cleanStyle, type Cell, type Column, type Style, type Tab } from './model.js';
import { colIndex, inside, parseRange, type Range } from './refs.js';
import { serialOf } from './values.js';

const group = (s: string): string => s.replace(/\B(?=(\d{3})+$)/gu, ',');

/** A number with no format: up to 10 significant digits. */
export function general(n: number): string {
  if (Number.isInteger(n) && Math.abs(n) < 1e15) return String(n);
  const a = Math.abs(n);
  if (a !== 0 && (a >= 1e15 || a < 1e-9)) return n.toExponential(5).replace(/\.?0+e/u, 'E').replace('e', 'E');
  return String(Number(n.toPrecision(10)));
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function sections(code: string): string[] {
  const out = [''];
  for (let i = 0; i < code.length; i++) {
    const ch = code[i]!;
    if (ch === '"') {
      const j = code.indexOf('"', i + 1);
      const end = j < 0 ? code.length : j + 1;
      out[out.length - 1] += code.slice(i, end);
      i = end - 1;
    } else if (ch === '\\') out[out.length - 1] += code.slice(i, ++i + 1);
    else if (ch === ';') out.push('');
    else out[out.length - 1] += ch;
  }
  return out;
}

type Tok = { lit: string } | { code: string };

function tokens(sec: string): Tok[] {
  const out: Tok[] = [];
  for (let i = 0; i < sec.length; i++) {
    const ch = sec[i]!;
    if (ch === '"') {
      const j = sec.indexOf('"', i + 1);
      out.push({ lit: sec.slice(i + 1, j < 0 ? sec.length : j) });
      i = j < 0 ? sec.length : j;
    } else if (ch === '\\') out.push({ lit: sec[++i] ?? '' });
    else if (ch === '_') {
      out.push({ lit: ' ' });
      i++;
    } else if (ch === '*') i++;
    else if (ch === '[') {
      const j = sec.indexOf(']', i);
      if (j < 0) break;
      const inner = sec.slice(i + 1, j);
      const cur = /^\$([^-]*)/u.exec(inner);
      if (cur) out.push({ lit: cur[1]! });
      i = j;
    } else out.push({ code: ch });
  }
  return out;
}

const bare = (t: Tok[]): string => t.map((x) => ('code' in x ? x.code : '\0')).join('');

/** Whether an Excel format code shows a date or time. */
export function isDateCode(code: string): boolean {
  if (FORMATS.includes(code)) return false;
  const b = bare(tokens(sections(code)[0]!)).replace(/general/giu, '');
  return /[ymdhs]/iu.test(b) && !/[0#?]/u.test(b);
}

function dateText(n: number, t: Tok[]): string | undefined {
  if (n < 0 || n > 2_958_465) return undefined;
  const d = new Date(Date.UTC(1899, 11, 30) + Math.round(n * 86_400) * 1000);
  const b = bare(t);
  const ampm = /AM\/PM|A\/P/iu.test(b);
  const parts: ({ lit: string } | { k: string; n: number })[] = [];
  for (let i = 0; i < t.length; ) {
    const x = t[i]!;
    if ('lit' in x) {
      parts.push(x);
      i++;
      continue;
    }
    const ap = /^(?:AM\/PM|A\/P)/iu.exec(b.slice(i, i + 5));
    if (ap) {
      parts.push({ k: 'p', n: ap[0].length });
      i += ap[0].length;
      continue;
    }
    const k = x.code.toLowerCase();
    if ('ymdhs'.includes(k)) {
      let j = i;
      while (b[j]?.toLowerCase() === k) j++;
      parts.push({ k, n: j - i });
      i = j;
    } else {
      parts.push({ lit: x.code });
      i++;
    }
  }
  const two = (v: number, len: number): string => (len > 1 ? String(v).padStart(2, '0') : String(v));
  const near = (i: number, step: number): string | undefined => {
    for (let j = i + step; j >= 0 && j < parts.length; j += step) {
      const p = parts[j]!;
      if ('k' in p) return p.k;
    }
    return undefined;
  };
  return parts
    .map((p, i) => {
      if ('lit' in p) return p.lit;
      const h = d.getUTCHours();
      switch (p.k) {
        case 'y':
          return p.n <= 2 ? two(d.getUTCFullYear() % 100, 2) : String(d.getUTCFullYear());
        case 'd':
          return p.n <= 2 ? two(d.getUTCDate(), p.n) : p.n === 3 ? DAYS[d.getUTCDay()]!.slice(0, 3) : DAYS[d.getUTCDay()]!;
        case 'h':
          return two(ampm ? h % 12 || 12 : h, p.n);
        case 's':
          return two(d.getUTCSeconds(), p.n);
        case 'p':
          return (h < 12 ? 'AM' : 'PM').slice(0, p.n === 3 ? 1 : 2);
        default: {
          if (p.n <= 2 && (near(i, -1) === 'h' || near(i, 1) === 's')) return two(d.getUTCMinutes(), p.n);
          const m = d.getUTCMonth();
          return p.n <= 2 ? two(m + 1, p.n) : p.n === 3 ? MONTHS[m]!.slice(0, 3) : p.n === 5 ? MONTHS[m]![0]! : MONTHS[m]!;
        }
      }
    })
    .join('');
}

function numberText(n: number, t: Tok[]): string | undefined {
  const b = bare(t);
  if (/general/iu.test(b)) return b.replace(/general/iu, general(n)).replace(/\0/gu, '');
  const m = /[0#?][0#?,]*(?:\.[0#?]*)?(?:[eE][+-][0#]+)?|\.[0#?]+/u.exec(b);
  if (!m) return b.includes('@') ? undefined : t.map((x) => ('lit' in x ? x.lit : x.code)).join('');
  const pat = m[0];
  const rest = b.slice(0, m.index) + b.slice(m.index + pat.length);
  if (/[0#?/]/u.test(rest)) return undefined;
  const lits = (from: number, to: number): string => t.slice(from, to).map((x) => ('lit' in x ? x.lit : x.code)).join('');
  let v = Math.abs(n) * 100 ** (rest.match(/%/gu)?.length ?? 0);
  const [mant, exp] = pat.split(/[eE]/u) as [string, string?];
  let [ip, fp = ''] = mant.split('.') as [string, string?];
  const scale = /,+$/u.exec(ip)?.[0].length ?? 0;
  v /= 1000 ** scale;
  ip = ip.slice(0, ip.length - scale);
  let body: string;
  if (exp) {
    const [a, e] = v.toExponential(Math.min(fp.length, 20)).split('e') as [string, string];
    const k = Number(e);
    body = `${a}E${k < 0 ? '-' : exp[0] === '+' ? '+' : ''}${String(Math.abs(k)).padStart(exp.length - 1, '0')}`;
  } else {
    if (v >= 1e21) return undefined;
    const [w, f = ''] = v.toFixed(Math.min(fp.length, 20)).split('.') as [string, string?];
    const need = (fp.match(/0/gu) ?? []).length;
    let frac = f;
    while (frac.length > need && frac.endsWith('0')) frac = frac.slice(0, -1);
    const zeros = (ip.match(/0/gu) ?? []).length;
    let whole = w === '0' && !zeros ? '' : w.padStart(zeros, '0');
    if (ip.includes(',')) whole = group(whole);
    body = whole + (frac ? `.${frac}` : '');
  }
  return lits(0, m.index) + body + lits(m.index + pat.length, t.length);
}

/** A number in an Excel format code, or undefined when unsupported. */
export function excelFormat(n: number, code: string): string | undefined {
  const s = sections(code);
  let i = 0;
  if (n < 0 && s.length > 1 && s[1]) i = 1;
  else if (n === 0 && s.length > 2 && s[2]) i = 2;
  const t = tokens(s[i]!);
  if (isDateCode(code)) return dateText(n, t);
  const out = numberText(n, t);
  if (out === undefined) return undefined;
  return n < 0 && i === 0 ? `-${out}` : out;
}

/** The text a cell shows. */
export function show(v: Cell | undefined, fmt?: string): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'string') {
    if (fmt && isDateCode(fmt)) {
      const n = serialOf(v);
      if (n !== undefined) return excelFormat(n, fmt) ?? v;
    }
    return v;
  }
  if (!fmt || fmt === 'text') return general(v);
  if (fmt === 'usd') return `${v < 0 ? '-' : ''}$${coreFormat(Math.abs(v), 'usd').slice(1).replace(/^\d+/u, group)}`;
  if (fmt === 'number' && !Number.isInteger(v)) return v.toFixed(2).replace(/\d+/u, group);
  if (FORMATS.includes(fmt)) return coreFormat(v, fmt);
  return excelFormat(v, fmt) ?? general(v);
}

/** The Excel code standing for a format. */
export function excelCode(fmt: string): string | undefined {
  return ({ text: undefined, number: '#,##0.00', integer: '#,##0', percent: '0.0%', usd: '"$"#,##0.00', ratio: '0.0"×"' } as Record<string, string | undefined>)[fmt] ??
    (FORMATS.includes(fmt) ? undefined : fmt);
}

/** Reads what a person typed into a cell. */
export function typed(s: string, col?: Column): Cell {
  if (s === '') return null;
  if (s[0] === "'" || (s[0] === '=' && s.length > 1)) return s;
  if (col?.format === 'text') return asText(s);
  const t = s.trim();
  if (/^(?:true|false)$/iu.test(t)) return t.toLowerCase() === 'true';
  if (col?.type === 'date' && serialOf(t) !== undefined) return t;
  const m = /^([-+]?)(\$?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)(e[-+]?\d+)?(%?)$/iu.exec(t);
  // Leading zeros mark codes such as 007, which stay text.
  if (!m || (/^0\d/u.test(m[3]!) && !m[2])) return asText(s);
  const n = Number(`${m[1]}${m[3]!.replace(/,/gu, '')}${m[4] ?? ''}`);
  if (!Number.isFinite(n) || (m[3]!.replace(/\D/gu, '').length > 15 && !m[4] && !t.includes('.'))) return asText(s);
  return m[5] ? Number((n / 100).toPrecision(15)) : n;
}

/** The text to edit for a stored cell. */
export function editable(v: Cell | undefined, col?: Column): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  if (typeof v === 'number') return String(v);
  if (v[0] === "'" || (v[0] === '=' && v.length > 1)) return v;
  return typed(v, col) === v ? v : `'${v}`;
}

export interface Styler {
  at(r: number, c: number): Column;
  col(c: number): Column | undefined;
}

const EMPTY: Column = {};

/** Resolves column settings and style ranges for each cell. */
export function styler(t: Tab): Styler {
  const cols = new Map<number, Column>();
  for (const [k, v] of Object.entries(t.columns ?? {})) {
    const c = colIndex(k);
    if (c === undefined) continue;
    cols.set(c, {
      ...cleanStyle(v),
      ...(typeof v.width === 'number' && v.width >= 20 ? { width: Math.min(v.width, 2000) } : {}),
      ...(v.type === 'date' ? { type: 'date' as const } : {}),
    });
  }
  const ranges: [Range, Style][] = [];
  for (const s of t.styles ?? []) {
    const g = parseRange(s.at);
    if (g) ranges.push([g, cleanStyle(s)]);
  }
  return {
    col: (c) => cols.get(c),
    at(r, c) {
      let out = cols.get(c) ?? EMPTY;
      for (const [g, s] of ranges) if (inside(g, r, c)) out = { ...out, ...s };
      return out;
    },
  };
}

