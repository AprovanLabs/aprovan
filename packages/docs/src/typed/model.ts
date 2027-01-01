// Reading and writing the root mapping of typed files.
import { isMap, isSeq, parseDocument, type Document } from 'yaml';
import { setMeta } from '../edit.js';
import {
  DocError,
  equal,
  isProps,
  own,
  put,
  readJson,
  readProps,
  type Json,
  type Props,
} from '../json.js';
import { parse, type Doc, type Problem, type ProblemCode } from '../parse.js';
import { eolOf, withEol } from '../markdown.js';
import { writeYaml } from '../yaml.js';
import { SHARED_KEYS, type Encoding } from './names.js';
import type { TypedFile } from './types.js';

export const fail = (why: string): never => {
  throw new DocError('invalid', why);
};

export const problem = (
  code: ProblemCode,
  message: string,
  severity: Problem['severity'] = 'error',
): Problem => ({ code, message, severity, start: 0, end: 0 });

export const copy = <T extends Json>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

let quick: ((text: string) => Props | undefined) | undefined;
/** A faster reader for large YAML that a built-in type wrote. */
export const quickYaml = (f: (text: string) => Props | undefined): void => {
  quick = f;
};

/** Reads a root mapping. Throws when it isn't one. */
export function readRoot(text: string, enc: Encoding): Props {
  if (!text.trim()) return {};
  if (enc !== 'json') return (text.length > 20_000 && quick?.(text)) || readProps(text);
  const v = readJson(text);
  if (!isProps(v)) throw new Error('expected a mapping of names to values');
  return v;
}

/** Shared keys first, in their usual order. */
export function ordered(root: Props): Props {
  const out: Props = {};
  for (const k of SHARED_KEYS) if (Object.hasOwn(root, k)) out[k] = root[k]!;
  for (const [k, v] of Object.entries(root))
    if (!Object.hasOwn(out, k)) put(out, k, v);
  return out;
}

export const fresh = (root: Props, enc: Encoding): string =>
  enc === 'json'
    ? `${JSON.stringify(ordered(root), null, 2)}\n`
    : enc === 'md'
      ? `---\n${writeYaml(ordered(root))}---\n`
      : writeYaml(ordered(root));

/** `text` holding `root`, with untouched keys kept as written. */
export function rewrite(text: string, enc: Encoding, root: Props): string {
  if (!text.trim()) return fresh(root, enc);
  const was = readRoot(text, enc);
  if (equal(was, root)) return text;
  const eol = eolOf(text);
  if (enc === 'json') return withEol(`${JSON.stringify(root, null, 2)}\n`, eol);
  try {
    const doc = parseDocument(text, { logLevel: 'error' });
    patchNode(doc, [], was, root);
    const out = withEol(doc.toString({ lineWidth: 0, flowCollectionPadding: true }), eol);
    if (equal(readRoot(out, enc), root)) return out;
  } catch {
    // Written afresh below.
  }
  return withEol(writeYaml(root), eol);
}

function patchNode(doc: Document, path: (string | number)[], was: Json, now: Json): void {
  const node = path.length ? doc.getIn(path, true) : doc.contents;
  if (isProps(was) && isProps(now) && isMap(node)) {
    for (const k of Object.keys(was)) if (!Object.hasOwn(now, k)) doc.deleteIn([...path, k]);
    for (const [k, v] of Object.entries(now)) {
      const o = own(was, k);
      if (equal(o, v)) continue;
      if (o === undefined) doc.setIn([...path, k], doc.createNode(v));
      else patchNode(doc, [...path, k], o, v);
    }
  } else if (Array.isArray(was) && Array.isArray(now) && isSeq(node) && now.length >= was.length) {
    now.forEach((v, i) => {
      if (i >= was.length) node.add(doc.createNode(v));
      else if (!equal(was[i], v)) patchNode(doc, [...path, i], was[i]!, v);
    });
  } else if (Array.isArray(was) && Array.isArray(now) && isSeq(node)) {
    node.items = now.map((v) => {
      const i = was.findIndex((w) => equal(w, v));
      return i >= 0 ? node.items[i] : doc.createNode(v);
    });
  } else doc.setIn(path, doc.createNode(now));
}

export const rootOfFile = (f: TypedFile): Props => ({
  ...f.meta,
  [f.type]: f.content,
});

export function writable(f: TypedFile): void {
  if (f.readOnly)
    throw new DocError('read-only', `${f.path} is read-only here`);
}

/** A document holding only these shared keys, to reuse document logic. */
const shells = new WeakMap<TypedFile, Doc>();
export function shellOf(f: TypedFile): Doc {
  if (f.doc) return f.doc;
  let d = shells.get(f);
  if (!d) {
    d = parse(Object.keys(f.meta).length ? `---\n${writeYaml(f.meta)}---\n` : '');
    d.meta = f.meta;
    d.state = f.state;
    d.readOnly = f.readOnly;
    shells.set(f, d);
  }
  return d;
}

/** Carries frontmatter changes made to the shell back into the file. */
export function viaShell(
  f: TypedFile,
  edit: (source: string) => string,
  set: (f: TypedFile, c: Record<string, Json | undefined>) => string,
): string {
  writable(f);
  const shell = shellOf(f);
  const out = edit(shell.source);
  if (out === shell.source) return f.source;
  const next = parse(out).meta;
  const changes: Record<string, Json | undefined> = {};
  for (const k of new Set([...Object.keys(shell.meta), ...Object.keys(next)]))
    if (!equal(own(shell.meta, k), own(next, k))) changes[k] = own(next, k);
  return Object.keys(changes).length ? set(f, changes) : f.source;
}

export function applyMeta(
  meta: Props,
  changes: Record<string, Json | undefined>,
): Props {
  const out: Props = { ...meta };
  for (const [k, v] of Object.entries(changes))
    if (v === undefined) delete out[k];
    else put(out, k, v);
  return out;
}

export const setDocMeta = (
  f: TypedFile,
  changes: Record<string, Json | undefined>,
): string => {
  writable(f);
  return setMeta(f.doc!, changes);
};

// ---- JSON Pointers ----

export const pointer = (path: (string | number)[]): string =>
  path
    .map((p) => `/${String(p).replace(/~/gu, '~0').replace(/\//gu, '~1')}`)
    .join('');

export const steps = (ptr: string): string[] =>
  ptr
    .slice(1)
    .split('/')
    .map((s) => s.replace(/~1/gu, '/').replace(/~0/gu, '~'));

/** Sets or removes the value at a pointer inside `root`. */
export function setAt(root: Props, ptr: string, v: Json | undefined): void {
  const path = steps(ptr);
  let at: Json = root;
  for (const k of path.slice(0, -1)) {
    let next: Json | undefined = Array.isArray(at)
      ? at[Number(k)]
      : isProps(at)
        ? own(at, k)
        : undefined;
    if (next === undefined || next === null || typeof next !== 'object') {
      if (v === undefined || !isProps(at)) return;
      next = {};
      put(at, k, next);
    }
    at = next;
  }
  const last = path.at(-1)!;
  if (Array.isArray(at)) {
    const i = Number(last);
    if (!Number.isInteger(i) || i < 0) return;
    if (v === undefined) at.splice(i, 1);
    else at[i] = v;
  } else if (isProps(at)) {
    if (v === undefined) delete at[last];
    else put(at, last, v);
  }
}
