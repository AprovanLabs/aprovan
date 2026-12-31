// Edits YAML inside a nested mapping, one entry at a time, and splits such
// a mapping into the lines of its entries.
import { isMap, isScalar, parseDocument, type YAMLMap } from 'yaml';
import {
  equal,
  isProps,
  own,
  put,
  readProps,
  type Json,
  type Props,
} from './json.js';
import { lineEnd, lineStart, nextLine } from './markdown.js';
import { splitEntries, type Entries } from './yaml.js';

type Pair = YAMLMap['items'][number];
type Node = { range?: [number, number, number] | null; anchor?: string };

const SIMPLE = /^[\p{L}_][\p{L}\p{N}_ .,'’?!()/-]*$/u;
const AMBIGUOUS = /^(?:y|n|yes|no|on|off|true|false|null)$/iu;

/** Double-quoted text on one line, safe for YAML 1.1 and 1.2 readers. */
const quoted = (s: string): string =>
  JSON.stringify(s).replace(
    /[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/gu,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

function scalar(v: Json, inFlow: boolean): string {
  if (typeof v === 'number') return Object.is(v, -0) ? '0' : String(v);
  if (typeof v !== 'string') return JSON.stringify(v);
  const plain =
    SIMPLE.test(v) &&
    !AMBIGUOUS.test(v) &&
    !v.endsWith(' ') &&
    !(inFlow && /[,?]/u.test(v));
  return plain ? v : quoted(v);
}

/** Any value on one line. */
export function oneLine(v: Json, inFlow = false): string {
  if (Array.isArray(v)) return `[${v.map((x) => oneLine(x, true)).join(', ')}]`;
  if (isProps(v)) {
    const all = Object.entries(v).map(
      ([k, x]) => `${scalar(k, true)}: ${oneLine(x, true)}`,
    );
    return all.length ? `{ ${all.join(', ')} }` : '{}';
  }
  return scalar(v, inFlow);
}

const rangeOf = (n: unknown): [number, number, number] | undefined =>
  (n as Node | null)?.range ?? undefined;

const pairOf = (m: YAMLMap, key: string): Pair | undefined =>
  m.items.find((p) => isScalar(p.key) && String(p.key.value) === key);

const rootOf = (text: string): YAMLMap | undefined => {
  const doc = parseDocument(text, { logLevel: 'error' });
  return !doc.errors.length && isMap(doc.contents) ? doc.contents : undefined;
};

/** Where a pair's content ends, before trailing blanks and line breaks. */
function contentEnd(text: string, p: Pair): number {
  const k = rangeOf(p.key)!;
  const v = rangeOf(p.value);
  let end = Math.max(k[1], v?.[1] ?? 0);
  while (end > k[1] && /\s/u.test(text[end - 1]!)) end--;
  return end;
}

/** The start of the line after a pair in a block mapping. */
const afterPair = (text: string, p: Pair): number =>
  nextLine(text, lineEnd(text, contentEnd(text, p)));

/** The colon after a key, or -1. */
function colonOf(text: string, p: Pair, limit: number): number {
  const k = rangeOf(p.key)!;
  const i = text.indexOf(':', k[1]);
  return i >= 0 && i < limit ? i : -1;
}

const splice = (s: string, a: number, b: number, t: string): string =>
  s.slice(0, a) + t + s.slice(b);

function inBlock(
  text: string,
  m: YAMLMap,
  key: string,
  v: Json | undefined,
  eol: string,
): string | undefined {
  const p = pairOf(m, key);
  const entry = (x: Json): string => `${scalar(key, false)}: ${oneLine(x)}`;
  if (!p) {
    if (v === undefined) return text;
    const last = m.items.at(-1);
    const k = last && rangeOf(last.key);
    if (!last || !k) return undefined;
    const indent = text.slice(lineStart(text, k[0]), k[0]);
    if (indent.trim()) return undefined;
    const at = afterPair(text, last);
    const lead = /[\r\n]$/u.test(text.slice(0, at)) ? '' : eol;
    return splice(text, at, at, `${lead}${indent}${entry(v)}${eol}`);
  }
  const k = rangeOf(p.key)!;
  const from = lineStart(text, k[0]);
  if (text.slice(from, k[0]).trim()) return undefined;
  if (v === undefined) return splice(text, from, afterPair(text, p), '');
  const end = contentEnd(text, p);
  const colon = colonOf(text, p, lineEnd(text, k[1]));
  if (colon < 0) return undefined;
  return splice(text, colon + 1, Math.max(end, colon + 1), ` ${oneLine(v)}`);
}

function inFlow(
  text: string,
  m: YAMLMap,
  key: string,
  v: Json | undefined,
): string | undefined {
  const box = rangeOf(m);
  if (!box) return undefined;
  const p = pairOf(m, key);
  const entry = (x: Json): string =>
    `${scalar(key, true)}: ${oneLine(x, true)}`;
  if (!p) {
    if (v === undefined) return text;
    const last = m.items.at(-1);
    if (!last) return splice(text, box[0] + 1, box[1] - 1, ` ${entry(v)} `);
    const at = contentEnd(text, last);
    return splice(text, at, at, `, ${entry(v)}`);
  }
  const k = rangeOf(p.key)!;
  const end = contentEnd(text, p);
  if (v !== undefined) {
    const colon = colonOf(text, p, Math.max(end, k[1]));
    return colon < 0
      ? splice(text, k[1], end, `: ${oneLine(v, true)}`)
      : splice(
          text,
          colon + 1,
          Math.max(end, colon + 1),
          ` ${oneLine(v, true)}`,
        );
  }
  const i = m.items.indexOf(p);
  const next = m.items[i + 1];
  const prev = m.items[i - 1];
  if (next) return splice(text, k[0], rangeOf(next.key)![0], '');
  if (prev) return splice(text, contentEnd(text, prev), end, '');
  return splice(text, box[0] + 1, box[1] - 1, '');
}

const patch = (
  text: string,
  m: YAMLMap,
  key: string,
  v: Json | undefined,
  eol: string,
): string | undefined =>
  m.flow ? inFlow(text, m, key, v) : inBlock(text, m, key, v, eol);

function reads(text: string | undefined, want: Props): text is string {
  if (text === undefined) return false;
  try {
    return equal(readProps(text), want);
  } catch {
    return false;
  }
}

function mapAt(text: string, path: string[]): YAMLMap | undefined {
  let m = rootOf(text);
  for (const key of path) {
    if (!m || m.anchor) return undefined;
    const next = pairOf(m, key)?.value;
    if (!isMap(next)) return undefined;
    m = next;
  }
  return m?.anchor ? undefined : m;
}

/**
 * Sets or removes `key` in the mapping at `path`, touching only that entry
 * where the layout allows. Undefined when the result can't be trusted.
 */
export function patchNested(
  text: string,
  path: string[],
  key: string,
  v: Json | undefined,
  eol = '\n',
): string | undefined {
  const want = readProps(text);
  const chain: Props[] = [want];
  for (const k of path) {
    const next = own(chain.at(-1)!, k);
    if (!isProps(next)) return undefined;
    chain.push(next);
  }
  const target = chain.at(-1)!;
  if (v === undefined) delete target[key];
  else put(target, key, v);

  const m = mapAt(text, path);
  const exact = m && patch(text, m, key, v, eol);
  if (reads(exact, want)) return exact;
  // Unusual layouts: rewrite the smallest enclosing entry that works.
  for (let i = path.length - 1; i >= 0; i--) {
    const outer = mapAt(text, path.slice(0, i));
    const out = outer && patch(text, outer, path[i]!, chain[i + 1]!, eol);
    if (reads(out, want)) return out;
  }
  const all = `${oneLine(want)}${eol}`;
  return reads(all, want) ? all : undefined;
}

/** The entries of the mapping one top-level entry holds. */
export interface Nested {
  /** The line that opens it, such as `state:`. */
  open: string;
  indent: string;
  /** Entries without that indentation. */
  inner: Entries;
}

const linesOf = (text: string): string[] =>
  text.match(/[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+$/gu) ?? [];

export const indented = (text: string, indent: string): string =>
  linesOf(text)
    .map((l) => (l.trim() ? indent + l : l))
    .join('');

/** Splits `state:\n  a: 1\n  b: 2` into its opening line and entries. */
export function splitNested(
  text: string,
  value: Json,
  eol = '\n',
): Nested | undefined {
  if (!isProps(value)) return undefined;
  const p = rootOf(text)?.items[0];
  const m = p?.value;
  if (!p || !isMap(m) || m.flow || m.anchor) return undefined;
  const k = rangeOf(p.key);
  const first = rangeOf(m.items[0]?.key);
  if (!k || !first) return undefined;
  const cut = nextLine(text, lineEnd(text, k[1]));
  const from = lineStart(text, first[0]);
  if (from < cut) return undefined;
  const indent = text.slice(from, first[0]);
  if (!/^ +$/u.test(indent)) return undefined;
  let body = '';
  for (const l of linesOf(text.slice(cut))) {
    if (l.startsWith(indent)) body += l.slice(indent.length);
    else if (!l.trim()) body += l.trimStart();
    else return undefined;
  }
  const inner = splitEntries(body, eol);
  if (!inner) return undefined;
  const got: Props = {};
  for (const e of inner.entries) put(got, e.key, e.value);
  return equal(got, value)
    ? { open: text.slice(0, cut), indent, inner }
    : undefined;
}

/** Writes a mapping one entry per line, for merging other layouts. */
export function nestedOf(key: string, value: Props, eol = '\n'): Nested {
  return {
    open: `${key}:${eol}`,
    indent: '  ',
    inner: {
      lead: '',
      entries: Object.entries(value).map(([k, v]) => ({
        key: k,
        text: `${scalar(k, false)}: ${oneLine(v)}${eol}`,
        value: v,
      })),
    },
  };
}
