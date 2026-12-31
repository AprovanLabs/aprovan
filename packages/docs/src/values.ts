// Variables a document declares, and how props and text read them.
import { isProps, own, put, readJson, type Json, type Props } from './json.js';

export type Scalar = string | number | boolean;
export type VariableType = 'string' | 'number' | 'boolean' | 'enum';

export interface Variable {
  type: VariableType;
  default: Scalar;
  /** The choices of an `enum`. */
  values?: string[];
  labels?: Record<string, string>;
  min?: number;
  max?: number;
  step?: number;
}

const MAX_VARIABLES = 64;
const TYPES: string[] = ['string', 'number', 'boolean', 'enum'];
const RESERVED = ['item', '__proto__', 'constructor', 'prototype'];

export const isVariableName = (name: string): boolean =>
  /^[A-Za-z_]\w{0,63}$/u.test(name) && !RESERVED.includes(name);

export function toNumber(v: unknown): number | undefined {
  const n =
    typeof v === 'string' &&
    /^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/iu.test(v.trim())
      ? Number(v)
      : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

/** Text for a value. Nothing is empty and structure is JSON. */
export const toText = (v: Json | undefined): string =>
  v === null || v === undefined
    ? ''
    : typeof v === 'object'
      ? JSON.stringify(v)
      : String(v);

/** A list given as a list, as JSON, or as comma-separated text. */
export function toList(v: Json | undefined): Json[] {
  if (Array.isArray(v)) return v;
  if (typeof v !== 'string' || !v.trim()) return [];
  const t = v.trim();
  if (t.startsWith('[')) {
    try {
      const out = readJson(t);
      if (Array.isArray(out)) return out;
    } catch {
      // Read below as comma-separated text.
    }
  }
  return t
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Why `value` doesn't fit a variable, or undefined when it does. */
export function misfit(v: Variable, value: unknown): string | undefined {
  switch (v.type) {
    case 'string':
      return typeof value === 'string' ? undefined : 'must be text';
    case 'boolean':
      return typeof value === 'boolean' ? undefined : 'must be true or false';
    case 'enum':
      return typeof value === 'string' && v.values?.includes(value)
        ? undefined
        : `must be one of ${(v.values ?? []).join(', ')}`;
    case 'number':
      if (typeof value !== 'number' || !Number.isFinite(value))
        return 'must be a number';
      if (v.min !== undefined && value < v.min)
        return `must be at least ${v.min}`;
      if (v.max !== undefined && value > v.max)
        return `must be at most ${v.max}`;
      return undefined;
  }
}

/** Reads the `state` of frontmatter. Declarations it can't use are skipped. */
export function readState(
  raw: Json | undefined,
  complain: (message: string) => void = () => {},
): Record<string, Variable> {
  const out: Record<string, Variable> = {};
  if (raw === undefined || raw === null) return out;
  if (!isProps(raw)) {
    complain('state must map names to variables');
    return out;
  }
  Object.entries(raw).forEach(([name, s], i) => {
    const no = (why: string): void =>
      complain(`state.${name}${why.startsWith('.') ? '' : ' '}${why}`);
    if (i >= MAX_VARIABLES)
      return no(`is past the limit of ${MAX_VARIABLES} variables`);
    if (!isVariableName(name)) return no('is not a usable name');
    if (!isProps(s)) return no('must be a mapping');
    const d = own(s, 'default');
    const given = own(s, 'values');
    const type =
      own(s, 'type') ??
      (Array.isArray(given)
        ? 'enum'
        : typeof d === 'number' || typeof d === 'boolean'
          ? typeof d
          : 'string');
    if (typeof type !== 'string' || !TYPES.includes(type))
      return no(`has unknown type ${toText(type)}; use ${TYPES.join(', ')}`);
    const v: Variable = { type: type as VariableType, default: '' };
    if (type === 'enum') {
      v.values = Array.isArray(given)
        ? given.filter((x) => x !== null && typeof x !== 'object').map(String)
        : [];
      if (!v.values.length) return no('needs a list of values');
      v.default = v.values[0]!;
    } else if (type === 'boolean') v.default = false;
    else if (type === 'number') {
      for (const k of ['min', 'max', 'step'] as const) {
        const x = own(s, k);
        if (x === undefined) continue;
        const n = toNumber(x);
        if (n === undefined || (k === 'step' && n <= 0))
          no(`.${k} is not a usable number`);
        else v[k] = n;
      }
      v.default = v.min ?? (v.max !== undefined && v.max < 0 ? v.max : 0);
    }
    const labels = own(s, 'labels');
    if (isProps(labels)) {
      v.labels = {};
      for (const [k, x] of Object.entries(labels)) put(v.labels, k, toText(x));
    }
    if (d !== undefined && d !== null) {
      const value =
        (type === 'enum' || type === 'string') && typeof d !== 'object'
          ? String(d)
          : type === 'number'
            ? (toNumber(d) ?? d)
            : d;
      const why = misfit(v, value);
      if (why) no(`.default ${why}`);
      else v.default = value as Scalar;
    }
    out[name] = v;
  });
  return out;
}

/** The starting value of every variable. */
export const defaults = (state: Record<string, Variable>): Props =>
  Object.fromEntries(Object.entries(state).map(([k, v]) => [k, v.default]));

const PATH = '[A-Za-z_]\\w*(?:\\.[\\w-]+|\\[\\d+\\])*';
const WHOLE = new RegExp(`^\\$(${PATH})$`, 'u');
const BARE = new RegExp(`^\\$?(${PATH})$`, 'u');
const INLINE = `\\{\\{\\s*\\$?(${PATH})\\s*\\}\\}`;

/** The path a whole-value reference such as `$item.name` reads. */
export const bindingOf = (v: Json | undefined): string | undefined =>
  typeof v === 'string' ? WHOLE.exec(v)?.[1] : undefined;

/** The path a `bind` or `name` prop gives, with or without `$`. */
export const namedBy = (v: Json | undefined): string | undefined =>
  typeof v === 'string' ? BARE.exec(v)?.[1] : undefined;

/** Every `{{path}}` in a text. */
export const placeholders = (
  text: string,
): { path: string; start: number; end: number }[] =>
  text.includes('{{')
    ? [...text.matchAll(new RegExp(INLINE, 'gu'))].map((m) => ({
        path: m[1]!,
        start: m.index,
        end: m.index + m[0].length,
      }))
    : [];

export const rootOf = (path: string): string => path.split(/[.[]/u)[0]!;

export const isKnown = (values: Props, path: string): boolean =>
  Object.hasOwn(values, rootOf(path));

/** Reads `name`, `name.key`, or `name[0]`. */
export function lookup(values: Props, path: string): Json | undefined {
  let at: Json | undefined = values;
  for (const part of path.replace(/\[(\d+)\]/gu, '.$1').split('.')) {
    if (Array.isArray(at)) {
      if (!/^\d+$/u.test(part)) return undefined;
      at = at[Number(part)];
    } else if (isProps(at)) at = own(at, part);
    else return undefined;
  }
  return at;
}

export const FORMATS = ['text', 'number', 'integer', 'percent', 'usd', 'ratio'];

const grouped = (n: number): string => {
  const [whole, rest] = Math.abs(n).toString().split(/(?=e)/u);
  return (
    (n < 0 ? '-' : '') + whole!.replace(/\B(?=(\d{3})+$)/gu, ',') + (rest ?? '')
  );
};

/** A value as a reader shows it. */
export function format(v: Json | undefined, how: Json = 'text'): string {
  if (v === null || v === undefined) return '—';
  if (typeof v !== 'number') return toText(v);
  switch (how) {
    case 'integer':
      return grouped(Math.round(v));
    case 'percent':
      return `${(v * 100).toFixed(1)}%`;
    case 'usd':
      return `$${v < 1 && v > 0 ? v.toFixed(4) : v.toFixed(2)}`;
    case 'ratio':
      return `${v < 10 ? v.toFixed(1) : Math.round(v)}×`;
    case 'number':
      return Number.isInteger(v) ? grouped(v) : v.toFixed(2);
    default:
      return String(v);
  }
}

/** Fills each `{{path}}` whose variable is known and leaves the rest. */
export const fill = (text: string, values: Props): string =>
  text.includes('{{')
    ? text.replace(new RegExp(INLINE, 'gu'), (all, path: string) =>
        isKnown(values, path) ? format(lookup(values, path)) : all,
      )
    : text;

/** Replaces variable references anywhere in a value. */
export function resolveValue(v: Json, values: Props): Json {
  if (typeof v === 'string') {
    if (v.startsWith('$$')) return v.slice(1);
    const path = bindingOf(v);
    if (path && isKnown(values, path)) return lookup(values, path) ?? null;
    return fill(v, values);
  }
  if (Array.isArray(v)) return v.map((x) => resolveValue(x, values));
  if (!isProps(v)) return v;
  const out: Props = {};
  for (const [k, x] of Object.entries(v)) put(out, k, resolveValue(x, values));
  return out;
}
