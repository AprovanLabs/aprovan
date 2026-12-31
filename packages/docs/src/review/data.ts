// JSON and YAML data, compared and merged key by key.
import { isMap, isScalar, parseDocument, type Document } from 'yaml';
import type { Conflict, Merged } from '../conflict.js';
import {
  equal,
  isProps,
  own,
  put,
  readJson,
  readProps,
  type Json,
  type Props,
} from '../json.js';
import { eolOf, lineStart, withEol } from '../markdown.js';
import { patchNested } from '../nested.js';
import type { Span } from '../types.js';
import { splitEntries, writeYaml } from '../yaml.js';
import { MAX_HUNKS } from './sequence.js';
import { draft } from './text.js';
import type { Draft, Plan } from './types.js';

export type Lang = 'json' | 'yaml';

const MAX_DATA = 1_000_000;
const MAX_DEPTH = 8;

// ---- Key paths ----

const PLAIN = /^[^.[\]"\\\s]+$/u;

/** `a.b`, with `["c.d"]` for keys that hold dots. */
export function keyPath(path: string[]): string {
  if (
    path.length === 1 &&
    !/[[\]"\\]/u.test(path[0]!) &&
    path[0] &&
    !path[0].includes('.')
  )
    return path[0]!;
  return path
    .map((k, i) =>
      PLAIN.test(k) ? (i ? `.${k}` : k) : `[${JSON.stringify(k)}]`,
    )
    .join('');
}

function pathOf(key: string): string[] {
  const out: string[] = [];
  const step = /\[("(?:[^"\\]|\\.)*")\]|\.?([^.[]+)/gu;
  for (const m of key.matchAll(step))
    out.push(m[1] ? (JSON.parse(m[1]) as string) : m[2]!);
  return out;
}

// ---- Reading and writing ----

export interface Data {
  lang: Lang;
  source: string;
  value: Props;
}

/** Reads a mapping. Undefined for anything else, or data that wouldn't survive rewriting. */
export function readData(source: string, lang: Lang): Data | undefined {
  if (source.length > MAX_DATA) return undefined;
  try {
    if (lang === 'json') {
      if (!source.trim()) return { lang, source, value: {} };
      const v = readJson(source);
      if (!isProps(v)) return undefined;
      // Long numbers would lose digits.
      for (const m of source.matchAll(
        /"(?:[^"\\]|\\.)*"|\d{16,}|\d[eE][-+]?\d{3}/gu,
      ))
        if (m[0][0] !== '"') return undefined;
      return { lang, source, value: v };
    }
    return { lang, source, value: readProps(source) };
  } catch {
    return undefined;
  }
}

function writeJson(v: Json, like: string): string {
  const body = like.trim();
  const eol = eolOf(like);
  const indent =
    /[{[]\r?\n([ \t]+)/u.exec(body)?.[1] ??
    (body && !body.includes('\n') ? '' : '  ');
  const end = /\s*$/u.exec(like)![0];
  return withEol(JSON.stringify(v, null, indent), eol) + (body ? end : eol);
}

const copy = (o: Props): Props => {
  const out: Props = {};
  for (const [k, v] of Object.entries(o)) put(out, k, v);
  return out;
};

/** Keys of `first`, with those only `second` has placed after their neighbors. */
export function order(first: string[], second: string[]): string[] {
  const have = new Set(first);
  const after = new Map<string | null, string[]>();
  let prev: string | null = null;
  for (const k of second) {
    if (have.has(k)) prev = k;
    else {
      const l = after.get(prev);
      if (l) l.push(k);
      else after.set(prev, [k]);
    }
  }
  return [
    ...(after.get(null) ?? []),
    ...first.flatMap((k) => [k, ...(after.get(k) ?? [])]),
  ];
}

function edit(doc: Document, path: string[], was: Props, now: Props): void {
  for (const k of Object.keys(was))
    if (!Object.hasOwn(now, k)) doc.deleteIn([...path, k]);
  for (const [k, v] of Object.entries(now)) {
    const o = own(was, k);
    if (equal(o, v)) continue;
    if (isProps(o) && isProps(v)) edit(doc, [...path, k], o, v);
    else doc.setIn([...path, k], v);
  }
}

function patchAll(
  text: string | undefined,
  path: string[],
  was: Props,
  now: Props,
  eol: string,
): string | undefined {
  for (const k of new Set([...Object.keys(was), ...Object.keys(now)])) {
    if (text === undefined) break;
    const [o, v] = [own(was, k), own(now, k)];
    if (equal(o, v)) continue;
    text =
      isProps(o) && isProps(v) && Object.keys(o).length && Object.keys(v).length
        ? patchAll(text, [...path, k], o, v, eol)
        : patchNested(text, path, k, v, eol);
  }
  return text;
}

/** Rewrites one YAML entry in place, keeping its comments. */
export function rewriteEntry(
  text: string,
  key: string,
  was: Json,
  now: Json,
  eol: string,
): string {
  if (isProps(was) && isProps(now)) {
    const exact = patchAll(text, [key], was, now, eol);
    if (exact !== undefined) return exact;
  }
  if (isProps(was) && isProps(now))
    try {
      const doc = parseDocument(text, { logLevel: 'error' });
      edit(doc, [key], was, now);
      const out = withEol(doc.toString({ lineWidth: 0 }), eol);
      if (equal(own(readProps(out), key), now)) return out;
    } catch {
      // Written afresh below.
    }
  return writeYaml({ [key]: now }, eol);
}

/** `like` with its content changed to `value`. `from` lends text for keys it has. */
function writeData(like: Data, value: Props, from?: Data): string {
  if (equal(like.value, value)) return like.source;
  if (from && equal(from.value, value)) return from.source;
  if (like.lang === 'json')
    return writeJson(
      value,
      like.source.trim() ? like.source : (from?.source ?? ''),
    );
  const eol = eolOf(like.source || from?.source || '');
  const mine = splitEntries(like.source, eol);
  if (mine) {
    const here = new Map(mine.entries.map((e) => [e.key, e]));
    const there = new Map(
      (from ? splitEntries(from.source, eol)?.entries : undefined)?.map((e) => [
        e.key,
        e,
      ]),
    );
    let out = mine.lead;
    for (const [k, v] of Object.entries(value)) {
      const [a, b] = [here.get(k), there.get(k)];
      if (a && equal(a.value, v)) out += a.text;
      else if (b && equal(b.value, v)) out += b.text;
      else
        out += a
          ? rewriteEntry(a.text, k, a.value, v, eol)
          : writeYaml({ [k]: v }, eol);
    }
    try {
      if (equal(readProps(out), value)) return out;
    } catch {
      // Written afresh below.
    }
  }
  return writeYaml(value, eol);
}

// ---- Where keys sit ----

type Spans = Map<string, Span>;

function jsonSpans(src: string, out: Spans): void {
  let i = 0;
  const skip = (): void => {
    while (i < src.length && ' \t\r\n'.includes(src[i]!)) i++;
  };
  const str = (): string => {
    const s = i++;
    while (src[i] !== '"') i += src[i] === '\\' ? 2 : 1;
    return JSON.parse(src.slice(s, ++i)) as string;
  };
  const value = (path: string[] | undefined): void => {
    skip();
    const c = src[i];
    if (c === '"') str();
    else if (c === '{') {
      i++;
      skip();
      while (src[i] !== '}') {
        const start = i;
        const k = str();
        skip();
        i++;
        const p = path && path.length < MAX_DEPTH ? [...path, k] : undefined;
        value(p);
        if (p) out.set(JSON.stringify(p), { start, end: i });
        skip();
        if (src[i] === ',') i++;
        skip();
      }
      i++;
    } else if (c === '[') {
      i++;
      skip();
      while (src[i] !== ']') {
        value(undefined);
        skip();
        if (src[i] === ',') i++;
        skip();
      }
      i++;
    } else while (i < src.length && !',]} \t\r\n'.includes(src[i]!)) i++;
  };
  value([]);
}

/** Where each key and its value sit, by JSON-encoded path. */
export function yamlSpans(src: string, offset = 0, depth = MAX_DEPTH): Spans {
  const out: Spans = new Map();
  const visit = (node: unknown, path: string[]): void => {
    if (!isMap(node) || path.length >= depth) return;
    for (const pair of node.items) {
      if (!isScalar(pair.key) || !pair.key.range) continue;
      const p = [...path, String(pair.key.value)];
      const v = pair.value as { range?: [number, number, number] } | null;
      const start = node.flow
        ? pair.key.range[0]
        : lineStart(src, pair.key.range[0]);
      let end = Math.max(pair.key.range[1], v?.range?.[1] ?? 0);
      while (end > start && /\s/u.test(src[end - 1]!)) end--;
      out.set(JSON.stringify(p), { start: start + offset, end: end + offset });
      visit(v, p);
    }
  };
  try {
    visit(parseDocument(src, { logLevel: 'error' }).contents, []);
  } catch {
    // Spans are a convenience.
  }
  return out;
}

export function spansOf(d: Data): Spans {
  if (d.lang === 'yaml') return yamlSpans(d.source);
  const out: Spans = new Map();
  if (d.source.trim()) jsonSpans(d.source, out);
  return out;
}

// ---- Comparing ----

export const show = (key: string, v: Json | undefined, lang: Lang): string =>
  v === undefined
    ? ''
    : lang === 'json'
      ? `${JSON.stringify(key)}: ${JSON.stringify(v, null, 2)}`
      : writeYaml({ [key]: v }).trimEnd();

interface Change {
  path: string[];
  was: Json | undefined;
  now: Json | undefined;
}

function changes(
  a: Props,
  b: Props,
  path: string[],
  depth: number,
  out: Change[],
): void {
  for (const k of order(Object.keys(b), Object.keys(a))) {
    const [was, now] = [own(a, k), own(b, k)];
    if (equal(was, now)) continue;
    if (isProps(was) && isProps(now) && path.length + 1 < depth)
      changes(was, now, [...path, k], depth, out);
    else out.push({ path: [...path, k], was, now });
  }
}

function restore(a: Props, b: Props, back: Change[], level: number): Props {
  const by = new Map<string, Change[]>();
  for (const c of back) {
    const k = c.path[level]!;
    const l = by.get(k);
    if (l) l.push(c);
    else by.set(k, [c]);
  }
  const out: Props = {};
  for (const k of order(Object.keys(b), Object.keys(a))) {
    const c = by.get(k);
    const v = !c
      ? own(b, k)
      : c[0]!.path.length === level + 1
        ? c[0]!.was
        : restore(own(a, k) as Props, own(b, k) as Props, c, level + 1);
    if (v !== undefined) put(out, k, v);
  }
  return out;
}

export function dataPlan(
  before: string,
  after: string,
  lang: Lang,
): Plan | undefined {
  const [a, b] = [readData(before, lang), readData(after, lang)];
  if (!a || !b) return undefined;
  let found: Change[] = [];
  changes(a.value, b.value, [], MAX_DEPTH, found);
  if (found.length > MAX_HUNKS) {
    found = [];
    changes(a.value, b.value, [], 1, found);
    if (found.length > MAX_HUNKS) return undefined;
  }
  const [sa, sb] = found.length
    ? [spansOf(a), spansOf(b)]
    : [new Map<string, Span>(), new Map<string, Span>()];
  const of = new Map<Draft, Change>();
  const drafts = found.map((c) => {
    const key = keyPath(c.path);
    const id = JSON.stringify(c.path);
    const leaf = c.path.at(-1)!;
    const kind =
      c.was === undefined ? 'add' : c.now === undefined ? 'del' : 'edit';
    const parent = sb.get(JSON.stringify(c.path.slice(0, -1)));
    const at =
      parent?.end ??
      (lang === 'json' ? Math.max(0, after.lastIndexOf('}')) : after.length);
    const was = sa.get(id);
    const d = draft(
      {
        verb: kind === 'add' ? 'Added' : kind === 'del' ? 'Removed' : 'Changed',
        name: key,
        many: 'setting',
      },
      {
        kind,
        scope: 'key',
        at: key,
        before: show(leaf, c.was, lang),
        after: show(leaf, c.now, lang),
        span: sb.get(id) ?? { start: at, end: at },
        ...(was ? { was } : {}),
      },
    );
    of.set(d, c);
    return d;
  });
  return {
    drafts,
    undo: (chosen) =>
      writeData(
        b,
        restore(
          a.value,
          b.value,
          [...chosen].map((d) => of.get(d)!),
          0,
        ),
        a,
      ),
  };
}

// ---- Merging ----

const pack = (v: Json | undefined, lang: Lang): string =>
  v === undefined
    ? ''
    : lang === 'json'
      ? JSON.stringify(v, null, 2)
      : writeYaml(v).trimEnd();

function unpack(text: string, lang: Lang): Json | undefined {
  if (!text.trim()) return undefined;
  try {
    return lang === 'json'
      ? readJson(text)
      : own(readProps(`v:\n  ${text.replace(/\r?\n/gu, '\n  ')}`), 'v');
  } catch {
    return text;
  }
}

/** Merges mappings key by key. Lists and other values are taken whole. */
export function mergeData(
  base: string,
  mine: string,
  theirs: string,
  lang: Lang,
): Merged | undefined {
  const [b, m, t] = [
    readData(base, lang),
    readData(mine, lang),
    readData(theirs, lang),
  ];
  if (!b || !m || !t) return undefined;
  const found: { path: string[]; all: (Json | undefined)[] }[] = [];
  const join = (x: Props, y: Props, z: Props, path: string[]): Props => {
    const out: Props = {};
    const keys = order(order(Object.keys(y), Object.keys(z)), Object.keys(x));
    for (const k of keys) {
      const [o, p, q] = [own(x, k), own(y, k), own(z, k)];
      let v: Json | undefined;
      if (equal(p, o)) v = q;
      else if (equal(q, o) || equal(p, q)) v = p;
      else if (
        isProps(p) &&
        isProps(q) &&
        (o === undefined || isProps(o)) &&
        path.length + 1 < MAX_DEPTH
      )
        v = join(o ?? {}, p, q, [...path, k]);
      else {
        v = p;
        found.push({ path: [...path, k], all: [o, p, q] });
      }
      if (v !== undefined) put(out, k, v);
    }
    return out;
  };
  const value = join(b.value, m.value, t.value, []);
  let text = writeData(m, value, t);
  if (!found.length) return { text, conflicts: [] };
  // Settling has only the text to tell the language by.
  if (!text.trim()) text = '{}\n';
  const as: Lang = isJson(text) ? 'json' : 'yaml';
  return {
    text,
    conflicts: found.map(
      ({ path, all: [o, p, q] }): Conflict => ({
        kind: 'key',
        key: keyPath(path),
        start: 0,
        end: text.length,
        base: pack(o, as),
        mine: pack(p, as),
        theirs: pack(q, as),
      }),
    ),
  };
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/** Puts chosen values into merged data. '' removes a key. */
export function settleData(text: string, chosen: Map<string, string>): string {
  if (!chosen.size) return text;
  const lang: Lang = isJson(text) ? 'json' : 'yaml';
  const d = readData(text, lang);
  if (!d) return text;
  const root = copy(d.value);
  for (const [key, raw] of chosen) {
    const path = pathOf(key);
    let at = root;
    for (const k of path.slice(0, -1)) {
      const next = own(at, k);
      const inner = isProps(next) ? copy(next) : {};
      put(at, k, inner);
      at = inner;
    }
    const v = unpack(raw, lang);
    if (v === undefined) delete at[path.at(-1)!];
    else put(at, path.at(-1)!, v);
  }
  return writeData(d, root);
}
