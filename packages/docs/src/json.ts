import { parse as parseYaml } from 'yaml';

export type Json =
  | null
  | boolean
  | number
  | string
  | Json[]
  | { [key: string]: Json };

/** Named values: props, frontmatter, or variables. */
export type Props = { [key: string]: Json };

export type DocErrorCode =
  | 'read-only'
  | 'invalid'
  | 'not-found'
  | 'unavailable';

export class DocError extends Error {
  readonly code: DocErrorCode;
  constructor(code: DocErrorCode, message: string) {
    super(message);
    this.name = 'DocError';
    this.code = code;
  }
}

export const isProps = (v: unknown): v is Props =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** An own value, never one inherited from `Object.prototype`. */
export const own = <T>(o: { [key: string]: T }, key: string): T | undefined =>
  Object.hasOwn(o, key) ? o[key] : undefined;

export function put<T>(o: { [key: string]: T }, key: string, value: T): void {
  if (key === '__proto__')
    Object.defineProperty(o, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true,
    });
  else o[key] = value;
}

const MAX_DEPTH = 64;
const MAX_VALUES = 200_000;

/** Copies parsed data into plain JSON, within limits on depth and size. */
function plain(v: unknown): Json {
  let budget = MAX_VALUES;
  const copy = (x: unknown, depth: number): Json => {
    if (--budget < 0) throw new Error('too many values');
    if (x === null || x === undefined) return null;
    if (typeof x === 'string' || typeof x === 'boolean') return x;
    if (typeof x === 'number') return Number.isFinite(x) ? x : null;
    if (typeof x === 'bigint') return Number(x);
    if (typeof x !== 'object') return null;
    if (depth > MAX_DEPTH) throw new Error('nested too deeply');
    if (Array.isArray(x)) return x.map((y) => copy(y, depth + 1));
    const out: Props = {};
    for (const [k, y] of Object.entries(x)) put(out, k, copy(y, depth + 1));
    return out;
  };
  return copy(v, 0);
}

export const firstLine = (e: unknown): string =>
  String(e instanceof Error ? e.message : e)
    .split('\n')[0]!
    .replace(/:$/u, '');

/** Reads YAML 1.2 (core schema) as JSON. Throws when it can't. */
function readYaml(text: string): Json {
  return plain(
    parseYaml(text, { maxAliasCount: 50, logLevel: 'error', schema: 'core' }),
  );
}

export function readJson(text: string): Json {
  return plain(JSON.parse(text));
}

/** Reads a mapping. Empty text is an empty mapping. */
export function readProps(text: string, lang: 'yaml' | 'json' = 'yaml'): Props {
  if (!text.trim()) return {};
  const v = lang === 'json' ? readJson(text) : readYaml(text);
  if (v === null && lang === 'yaml') return {};
  if (!isProps(v)) throw new Error('expected a mapping of names to values');
  return v;
}

export function equal(a: Json | undefined, b: Json | undefined): boolean {
  if (a === b) return true;
  if (Array.isArray(a))
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((x, i) => equal(x, b[i]))
    );
  if (!isProps(a) || !isProps(b)) return false;
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((k) => Object.hasOwn(b, k) && equal(a[k], b[k]))
  );
}
