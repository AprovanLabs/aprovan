// The `data` a document declares in its frontmatter. `@aprovan/docs/data`
// reads the files it names.
import { asDoc, editable, headOf, setMeta } from './edit.js';
import { isMarkdown, kindOf } from './files.js';
import {
  DocError,
  equal,
  isProps,
  own,
  put,
  type Json,
  type Props,
} from './json.js';
import { eolOf } from './markdown.js';
import { patchNested } from './nested.js';
import type { Doc } from './parse.js';
import { resolveRef, splitRef } from './refs.js';
import {
  bindingOf,
  isVariableName,
  lookup,
  placeholders,
  type Scalar,
} from './values.js';

export const MAX_SOURCES = 32;

type Many = string | string[];

/** A test on one field of a result. Every test given must hold. */
export interface Filter {
  bind: string;
  /** Equal to this, or to any of a list. */
  is?: Scalar | Scalar[];
  /** Not equal to this, or to any of a list. */
  not?: Scalar | Scalar[];
  above?: number | string;
  below?: number | string;
}

/** Selects files, or narrows a list of records. */
export interface Query {
  /** Globs relative to the document. A path ending in `/` is a folder. */
  files?: Many;
  exclude?: Many;
  /** An RE2 regular expression on the path relative to the document. */
  match?: string;
  /** A data reference, or `$name` of an earlier entry, in place of files. */
  from?: string;
  where?: Filter | Filter[];
  /** Fields to sort by. `-field` sorts downward. */
  sort?: Many;
  /** Files to put first, in this order. */
  order?: string[];
  limit?: number | string;
  /** Adds each file's content. */
  content?: boolean;
}

/** One entry of `data`: a reference to a file, or a query. */
export type Source = string | Query;

export const QUERY_KEYS = [
  'files',
  'exclude',
  'match',
  'from',
  'where',
  'sort',
  'order',
  'limit',
  'content',
];

const readable = (ref: string): boolean => {
  // A bare fragment names a place in the same file.
  if (/^#[^\s#]/u.test(ref.trim())) return true;
  const t = resolveRef('', ref);
  if (t.type === 'external' || (t.type === 'invalid' && t.reason !== 'outside'))
    return false;
  const kind = kindOf(splitRef(ref).path);
  return kind === 'data' || isMarkdown(kind);
};

/** Whether an entry under `data` belongs to this format. */
export function isSource(v: Json | undefined): boolean {
  if (typeof v === 'string') return readable(v);
  return (
    isProps(v) && ['files', 'match', 'from'].some((k) => Object.hasOwn(v, k))
  );
}

/** The entries of `data` that name files or queries. Others are ignored. */
export function sourcesOf(d: Doc | string): Record<string, Source> {
  const doc = asDoc(d);
  const out: Record<string, Source> = {};
  const raw = own(doc.meta, 'data');
  if (!isProps(raw)) return out;
  let n = 0;
  for (const [name, v] of Object.entries(raw)) {
    if (!isSource(v) || !isVariableName(name) || Object.hasOwn(doc.state, name))
      continue;
    if (n++ >= MAX_SOURCES) break;
    put(out, name, v as Source);
  }
  return out;
}

/** Why entries that look like sources are ignored. */
export function sourceProblems(doc: Doc): string[] {
  const raw = own(doc.meta, 'data');
  if (!isProps(raw)) return [];
  const out: string[] = [];
  let n = 0;
  for (const [name, v] of Object.entries(raw)) {
    if (!isSource(v)) continue;
    if (!isVariableName(name)) out.push(`data.${name} is not a usable name`);
    else if (Object.hasOwn(doc.state, name))
      out.push(`data.${name} is already a variable in state`);
    else if (n++ >= MAX_SOURCES)
      out.push(`data.${name} is past the limit of ${MAX_SOURCES} entries`);
    else if (isProps(v))
      for (const k of Object.keys(v))
        if (!QUERY_KEYS.includes(k)) out.push(`data.${name}.${k} is not known`);
  }
  return out;
}

/** Sets one entry of `data`, or removes it with `null`. */
export function setSource(
  d: Doc | string,
  name: string,
  source: Source | null,
): string {
  const doc = editable(d);
  if (!isVariableName(name))
    throw new DocError('invalid', `${name} is not a usable name`);
  const v = source === null ? undefined : (source as unknown as Json);
  if (v !== undefined && !isSource(v))
    throw new DocError('invalid', `${name} must name a file or a query`);
  const raw = own(doc.meta, 'data');
  if (raw === undefined || raw === null)
    return v === undefined ? doc.source : setMeta(doc, { data: { [name]: v } });
  if (!isProps(raw))
    throw new DocError('invalid', 'data already holds something else');
  if (equal(own(raw, name), v)) return doc.source;
  if (v === undefined && Object.keys(raw).length === 1)
    return setMeta(doc, { data: undefined });
  const head = headOf(doc)!;
  const inner = patchNested(head.inner, ['data'], name, v, eolOf(doc.source));
  if (inner === undefined)
    throw new DocError('invalid', `${name} can't be saved in this frontmatter`);
  return head.open + inner + head.close + doc.source.slice(doc.head!.end);
}

// ---- References held in `data` ----

export const isGlob = (s: string): boolean => /[*{]/u.test(s);

/** Splits a glob into its fixed folders and the rest. */
export function splitGlob(glob: string): [string, string] {
  const parts = glob.split('/');
  let i = 0;
  while (i < parts.length - 1 && !isGlob(parts[i]!)) i++;
  return [parts.slice(0, i).join('/'), parts.slice(i).join('/')];
}

const LISTS = ['files', 'exclude', 'order'] as const;

/**
 * Maps every path written in `data`. `glob` is true for patterns. Returns
 * the paths in order and the rewritten value.
 */
export function mapSources(
  raw: Json | undefined,
  to: (ref: string, name: string, glob: boolean) => string | undefined,
): { value: Json | undefined; changed: boolean } {
  if (!isProps(raw)) return { value: raw, changed: false };
  let changed = false;
  const one = (v: Json, name: string, glob = false): Json => {
    if (typeof v !== 'string' || !v.trim()) return v;
    const next = to(v, name, glob);
    if (next === undefined || next === v) return v;
    changed = true;
    return next;
  };
  const out: Props = {};
  for (const [name, v] of Object.entries(raw)) {
    if (!isSource(v) || !isVariableName(name)) put(out, name, v);
    else if (typeof v === 'string') put(out, name, one(v, name));
    else {
      const q: Props = { ...(v as Props) };
      const from = own(q, 'from');
      if (typeof from === 'string' && !from.startsWith('$'))
        q['from'] = one(from, name);
      for (const k of LISTS) {
        const x = own(q, k);
        const each = (y: Json): Json =>
          one(y, name, k !== 'order' && typeof y === 'string' && isGlob(y));
        if (Array.isArray(x)) q[k] = x.map(each);
        else if (x !== undefined) q[k] = each(x);
      }
      put(out, name, q);
    }
  }
  return { value: changed ? out : raw, changed };
}

// ---- Results ----

/** Whether a value has the shape of a file a query found. */
export const isFileRecord = (v: Json | undefined): v is Props =>
  isProps(v) &&
  typeof own(v, 'path') === 'string' &&
  typeof own(v, 'ref') === 'string' &&
  typeof own(v, 'kind') === 'string' &&
  isProps(own(v, 'meta'));

/** The path in `$item.ref` or `{{item.ref}}`, when that is all there is. */
export function refBinding(v: Json | undefined): string | undefined {
  if (typeof v !== 'string') return undefined;
  const whole = bindingOf(v);
  if (whole) return whole;
  let t = v.trim();
  if (!t.startsWith('{') && !/^%7b/iu.test(t)) return undefined;
  try {
    t = decodeURIComponent(t);
  } catch {
    return undefined;
  }
  const [p, more] = placeholders(t);
  return p && !more && p.start === 0 && p.end === t.length ? p.path : undefined;
}

/**
 * The reference `$item.ref` or `{{item.ref}}` stands for. Only the `ref` of
 * a file that a query returned, listed in `refs`, is accepted.
 */
export function boundRef(
  v: Json | undefined,
  values: Props,
  refs: Iterable<string> | undefined,
): string | undefined {
  const path = refs && refBinding(v);
  if (!path || !path.endsWith('.ref')) return undefined;
  const holder = lookup(values, path.slice(0, -4));
  if (!isFileRecord(holder)) return undefined;
  const ref = holder['ref'] as string;
  const ok = refs instanceof Set ? refs.has(ref) : [...refs].includes(ref);
  return ok ? ref : undefined;
}
