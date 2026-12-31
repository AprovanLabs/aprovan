// Evaluates the `data` of a document against a snapshot of files.
import { holds } from '../blocks.js';
import { asDoc } from '../edit.js';
import {
  dirOf,
  isMarkdown,
  kindOf,
  nameOf,
  relativePath,
  stemOf,
  type FileKind,
} from '../files.js';
import type { HostFiles } from '../host.js';
import {
  DocError,
  firstLine,
  isProps,
  own,
  put,
  type Json,
  type Props,
} from '../json.js';
import { anchor, describe } from '../outline.js';
import { isBlock, parse, textOf, type Doc, type Node } from '../parse.js';
import { formatRef, resolveRef } from '../refs.js';
import {
  QUERY_KEYS,
  sourcesOf,
  type Filter,
  type Query,
  type Source,
} from '../sources.js';
import {
  bindingOf,
  defaults,
  lookup,
  namedBy,
  rootOf,
  toNumber,
  toText,
  type Scalar,
} from '../values.js';
import {
  checkMatch,
  groupsOf,
  pattern,
  within,
  type Pattern,
} from './pattern.js';
import { natural, readData, select } from './read.js';

export const LIMITS = {
  results: 1000,
  candidates: 10_000,
  patterns: 500,
  content: 4 * 1024 * 1024,
};

/** Files held in memory. */
export interface Snapshot {
  paths(): Iterable<string>;
  /** The text of a file, or undefined when it can't be read. */
  text(path: string): string | undefined;
  /** Lets parsed files be reused while their revision holds. */
  rev?(path: string): string | undefined;
}

/** A snapshot of files given as path to text. */
export const snapshot = (files: Record<string, string>): Snapshot => ({
  paths: () => Object.keys(files),
  text: (p) => own(files, p),
});

export interface FileRecord {
  /** From the tree's root. */
  path: string;
  /** Relative to the document that asked. */
  ref: string;
  /** The file name without its extension. */
  name: string;
  /** The folder relative to the document that asked. */
  folder: string;
  kind: FileKind;
  id?: string;
  title: string;
  summary: string;
  tags: string[];
  words?: number;
  meta: Props;
  match?: Record<string, string>;
  content?: Json;
}

/** What a result depends on. */
export interface Deps {
  /** Files that were read or named. */
  files: string[];
  /** Folders that were searched. '' is the root. */
  folders: string[];
}

export interface DataProblem {
  /** The entry of `data`, or '' for a lone query. */
  name: string;
  message: string;
}

export interface Found {
  items: Json[];
  /** The `ref` of every file returned. */
  refs: string[];
  /** The path each of those leads to. */
  granted: Record<string, string>;
  deps: Deps;
  problems: DataProblem[];
}

export interface Loaded {
  values: Props;
  refs: string[];
  granted: Record<string, string>;
  deps: Deps;
  problems: DataProblem[];
  /** Variables that `where` and `limit` read. */
  uses: string[];
}

/** Whether a change to `path` may change the result. */
export const affects = (deps: Deps, path: string): boolean =>
  deps.files.includes(path) || deps.folders.some((d) => within(path, d));

// ---- Parsed files ----

interface Info {
  id?: string;
  title: string;
  summary: string;
  tags: string[];
  words: number;
  meta: Props;
  body: string;
}
type Parsed = { info: Info } | { data: Json } | { error: string };

const cache = new Map<string, { rev: string; parsed: Parsed }>();
const MAX_CACHED = 3000;

const bodyOf = (doc: Doc): string =>
  doc.source
    .slice(doc.head?.end ?? 0)
    .replace(/^\uFEFF/u, '')
    .replace(/^(?:[ \t]*(?:\r\n|\r|\n))+/u, '');

/** Words in the prose of some Markdown. */
export function countWords(nodes: Node[]): number {
  let n = 0;
  const count = (s: string): void => {
    for (const w of s.split(/\s+/u)) if (/[\p{L}\p{N}]/u.test(w)) n++;
  };
  for (const x of nodes) {
    if (isBlock(x)) {
      if (x.name !== 'notes') n += countWords(x.children);
    } else if (x.type === 'code' || x.type === 'html' || x.type === 'image')
      continue;
    else if (
      x.type === 'paragraph' ||
      x.type === 'heading' ||
      x.type === 'tableCell'
    )
      count(textOf(x));
    else if (x.children) n += countWords(x.children);
  }
  return n;
}

function parsed(files: Snapshot, path: string): Parsed | undefined {
  const rev = files.rev?.(path);
  const hit = rev === undefined ? undefined : cache.get(path);
  if (hit && hit.rev === rev) return hit.parsed;
  const text = files.text(path);
  if (text === undefined) return undefined;
  let out: Parsed;
  if (kindOf(path) === 'data') {
    try {
      out = { data: readData(path, text) };
    } catch (e) {
      out = { error: firstLine(e) };
    }
  } else {
    const doc = parse(text);
    const { id, title, summary, tags } = describe(doc);
    out = {
      info: {
        ...(id ? { id } : {}),
        title,
        summary,
        tags,
        words: countWords(doc.children),
        meta: doc.meta,
        body: bodyOf(doc),
      },
    };
  }
  if (rev !== undefined) {
    if (cache.size >= MAX_CACHED) cache.delete(cache.keys().next().value!);
    cache.set(path, { rev, parsed: out });
  }
  return out;
}

// ---- Evaluation ----

class Run {
  files = new Set<string>();
  folders = new Set<string>();
  refs = new Map<string, string>();
  uses = new Set<string>();
  problems: DataProblem[] = [];
  budget = LIMITS.content;
  name = '';
  private all?: string[];
  private set?: Set<string>;
  constructor(
    readonly from: string,
    readonly snap: Snapshot,
    readonly values: Props,
    readonly known: Set<string> = new Set(),
  ) {}
  paths(): string[] {
    return (this.all ??= [...this.snap.paths()]);
  }
  has(path: string): boolean {
    return (this.set ??= new Set(this.paths())).has(path);
  }
  warn(message: string): void {
    if (this.problems.length < 50)
      this.problems.push({ name: this.name, message });
  }
  deps(): Deps {
    return { files: [...this.files], folders: [...this.folders] };
  }
  spend(v: Json): Json | undefined {
    this.budget -= typeof v === 'string' ? v.length : JSON.stringify(v).length;
    if (this.budget >= 0) return v;
    if (this.budget > -Infinity) {
      this.warn('There is too much content to load, so some was left out');
      this.budget = -Infinity;
    }
    return undefined;
  }
}

const fail = (why: string): never => {
  throw new DocError('invalid', why);
};

function record(
  run: Run,
  path: string,
  content: boolean,
  match?: Record<string, string>,
): FileRecord {
  const kind = kindOf(path)!;
  const name = nameOf(stemOf(path));
  const dir = dirOf(path);
  const r: FileRecord = {
    path,
    ref: formatRef(run.from, path, { plain: true }),
    name,
    folder: relativePath(run.from, dir),
    kind,
    title: name,
    summary: '',
    tags: [],
    meta: {},
  };
  if (isMarkdown(kind) || (kind === 'data' && content)) {
    run.files.add(path);
    const p = parsed(run.snap, path);
    if (p && 'info' in p) {
      const i = p.info;
      if (i.id) r.id = i.id;
      r.title = i.title || name;
      r.summary = i.summary;
      r.tags = i.tags;
      r.words = i.words;
      r.meta = i.meta;
      if (content) {
        const c = run.spend(i.body);
        if (c !== undefined) r.content = c;
      }
    } else if (p && 'data' in p) {
      const c = run.spend(p.data);
      if (c !== undefined) r.content = c;
    } else if (p) run.warn(p.error);
  }
  if (match) r.match = match;
  return r;
}

const asJson = (r: FileRecord): Json => r as unknown as Json;

function locate(run: Run, ref: string): { path: string; hash: string } {
  const t = resolveRef(run.from, ref);
  if (t.type !== 'local') return fail(`${ref} is not a file in this tree`);
  run.files.add(t.path);
  if (!run.has(t.path)) fail(`There is no file ${t.path}`);
  return { path: t.path, hash: t.hash ?? '' };
}

function dataAt(run: Run, path: string, hash: string): Json {
  if (kindOf(path) !== 'data') fail(`${path} is not a JSON or YAML file`);
  const p = parsed(run.snap, path);
  if (!p) return fail(`${path} can't be read`);
  if ('error' in p) return fail(p.error);
  const v = select((p as { data: Json }).data, hash);
  if (v === undefined)
    return fail(
      hash.startsWith('/')
        ? `${path} has nothing at #${hash}`
        : `#${hash} should start with /, as in #/${hash}`,
    );
  return v;
}

function direct(run: Run, ref: string): Json {
  const { path, hash } = locate(run, ref);
  const kind = kindOf(path);
  if (!isMarkdown(kind)) return run.spend(dataAt(run, path, hash)) ?? null;
  const r = record(run, path, true);
  if (hash) {
    const doc = parse(run.snap.text(path) ?? '');
    const at = anchor(doc, hash) ?? fail(`${path} has no section #${hash}`);
    r.content = doc.source.slice(at.start, at.end).trim();
  }
  run.refs.set(r.ref, path);
  return asJson(r);
}

// ---- Filters ----

const isScalar = (v: unknown): v is Scalar =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean';

const field = (item: Json, bind: string): Json | undefined => {
  if (!isProps(item)) return bind === 'value' ? item : undefined;
  return Object.hasOwn(item, bind)
    ? item[bind]
    : lookup(item, namedBy(bind) ?? bind);
};

function compare(a: Json | undefined, b: Json | undefined): number {
  const [x, y] = [toNumber(a), toNumber(b)];
  if (x !== undefined && y !== undefined) return x - y;
  return natural(toText(a), toText(b));
}

const any = (v: Json | undefined, want: Scalar | Scalar[]): boolean =>
  Array.isArray(want) ? want.some((w) => holds(v, w)) : holds(v, want);

/** Whether one result passes a filter. */
export function passes(f: Filter, item: Json): boolean {
  const v = field(item, f.bind);
  const has = (k: keyof Filter): boolean => f[k] !== undefined && f[k] !== null;
  if (!has('is') && !has('not') && !has('above') && !has('below'))
    return holds(v, undefined);
  if (has('is') && !any(v, f.is!)) return false;
  if (has('not') && any(v, f.not!)) return false;
  const set = v !== undefined && v !== null && v !== '';
  if (has('above') && !(set && compare(v, f.above) > 0)) return false;
  if (has('below') && !(set && compare(v, f.below) < 0)) return false;
  return true;
}

const empty = (v: Json | undefined): boolean =>
  v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);

function variable(run: Run, path: string): Json | undefined {
  run.uses.add(rootOf(path));
  return lookup(run.values, path);
}

function filtersOf(run: Run, raw: Json | undefined): Filter[] {
  if (raw === undefined || raw === null) return [];
  const out: Filter[] = [];
  for (const c of Array.isArray(raw) ? raw : [raw]) {
    if (!isProps(c) || typeof own(c, 'bind') !== 'string')
      return fail('Each condition in where needs bind');
    const f: Record<string, Json> = { bind: c['bind']! };
    let skip = false;
    for (const [k, given] of Object.entries(c)) {
      if (k === 'bind') continue;
      if (!['is', 'not', 'above', 'below'].includes(k))
        fail(`where has no ${k}. Use is, not, above, or below`);
      let v: Json | undefined = given;
      const path = bindingOf(given);
      if (path) {
        v = variable(run, path);
        if (empty(v)) skip = true;
      }
      if (skip || v === null || v === undefined) continue;
      const list = k === 'is' || k === 'not';
      if (!(isScalar(v) || (list && Array.isArray(v) && v.every(isScalar))))
        fail(`where.${k} has an unusable value`);
      f[k] = v;
    }
    if (!skip) out.push(f as unknown as Filter);
  }
  return out;
}

function many(raw: Json | undefined, key: string): string[] {
  if (raw === undefined || raw === null) return [];
  const all = typeof raw === 'string' ? [raw] : raw;
  if (!Array.isArray(all) || !all.every((s) => typeof s === 'string'))
    return fail(`${key} must be text or a list of text`);
  if (all.length > LIMITS.patterns) fail(`${key} has too many entries`);
  return all as string[];
}

const hidden = (path: string): boolean => /(?:^|\/)\./u.test(path);

function findFiles(run: Run, q: Props): Json[] {
  const globs = many(own(q, 'files'), 'files');
  const match = own(q, 'match');
  if (match !== undefined && match !== null && typeof match !== 'string')
    fail('match must be text');
  const re = typeof match === 'string' && match ? checkMatch(match) : undefined;
  const content = own(q, 'content') === true;
  const pats: Pattern[] = globs.length
    ? globs.map((g) => pattern(run.from, g))
    : [{ dir: dirOf(run.from), test: (p) => within(p, dirOf(run.from)) }];
  const out = many(own(q, 'exclude'), 'exclude').map((g) =>
    pattern(run.from, g),
  );
  for (const p of pats) {
    if (p.file === undefined) run.folders.add(p.dir);
    else {
      run.files.add(p.file);
      if (!run.has(p.file)) run.warn(`There is no file ${p.file}`);
    }
  }
  const chosen: { path: string; match?: Record<string, string> }[] = [];
  const seen = new Set<string>([run.from]);
  let looked = 0;
  for (const p of pats) {
    const group =
      p.file === undefined
        ? run.paths().filter(p.test)
        : run.has(p.file)
          ? [p.file]
          : [];
    for (const path of group.sort(natural)) {
      if (seen.has(path) || !kindOf(path) || hidden(path)) continue;
      if (out.some((o) => o.test(path))) continue;
      if (++looked > LIMITS.candidates)
        fail(`More than ${LIMITS.candidates} files to search. Narrow files`);
      const groups = re
        ? groupsOf(re, relativePath(run.from, path))
        : undefined;
      if (re && !groups) continue;
      seen.add(path);
      chosen.push({
        path,
        ...(groups && Object.keys(groups).length ? { match: groups } : {}),
      });
    }
  }
  return chosen.map((c) => asJson(record(run, c.path, content, c.match)));
}

function rowsOf(run: Run, from: Json): Json[] {
  if (typeof from !== 'string')
    return fail('from must be a reference or $name');
  let v: Json | undefined;
  const path = bindingOf(from);
  if (path) {
    if (!run.known.has(rootOf(path)))
      fail(`from: ${from} must name an earlier entry of data`);
    v = lookup(run.values, path);
  } else {
    const at = locate(run, from);
    v = run.spend(dataAt(run, at.path, at.hash)) ?? null;
  }
  if (v === undefined || v === null) return [];
  if (Array.isArray(v)) return v;
  if (!isProps(v)) return fail(`from: ${from} is not a list or a mapping`);
  return Object.entries(v).map(
    ([key, x]): Json => (isProps(x) ? { key, ...x } : { key, value: x }),
  );
}

function evaluate(run: Run, q: Props): Json[] {
  for (const k of Object.keys(q))
    if (!QUERY_KEYS.includes(k))
      fail(`${k} is not known. Use ${QUERY_KEYS.join(', ')}`);
  const from = own(q, 'from');
  const derived = from !== undefined && from !== null;
  if (
    derived &&
    ['files', 'exclude', 'match', 'order', 'content'].some((k) =>
      Object.hasOwn(q, k),
    )
  )
    fail('from can be combined only with where, sort, and limit');
  const filters = filtersOf(run, own(q, 'where'));
  let items = (derived ? rowsOf(run, from) : findFiles(run, q)).filter((i) =>
    filters.every((f) => passes(f, i)),
  );

  const keys = many(own(q, 'sort'), 'sort').map((s) =>
    s.startsWith('-') ? { k: s.slice(1), d: -1 } : { k: s, d: 1 },
  );
  if (keys.length)
    items = [...items].sort((a, b) => {
      for (const { k, d } of keys) {
        const [x, y] = [field(a, k), field(b, k)];
        if (empty(x) || empty(y)) {
          if (empty(x) !== empty(y)) return empty(x) ? 1 : -1;
          continue;
        }
        const c = compare(x, y);
        if (c) return c * d;
      }
      return 0;
    });

  const order = many(own(q, 'order'), 'order');
  if (order.length) {
    const rank = new Map<string, number>();
    order.forEach((ref, i) => {
      const t = resolveRef(run.from, ref);
      if (t.type === 'local' && !rank.has(t.path)) rank.set(t.path, i);
    });
    const of = (i: Json): number =>
      rank.get((i as Props)['path'] as string) ?? Infinity;
    items = [...items].sort((a, b) => {
      const [x, y] = [of(a), of(b)];
      return x === y ? 0 : x < y ? -1 : 1;
    });
  }

  let limit: Json | undefined = own(q, 'limit');
  const bound = bindingOf(limit);
  if (bound) limit = variable(run, bound);
  let most = LIMITS.results;
  if (!empty(limit)) {
    const n = toNumber(limit);
    if (n === undefined || n < 0) fail('limit must be a number');
    most = Math.min(most, Math.floor(n!));
  } else if (items.length > most)
    run.warn(`Only the first ${most} of ${items.length} results are shown`);
  items = items.slice(0, most);
  if (!derived)
    for (const i of items as Props[])
      run.refs.set(i['ref'] as string, i['path'] as string);
  return items;
}

/** Runs one query written in the file `from`. */
export function query(
  q: Query,
  from: string,
  files: Snapshot,
  values: Props = {},
): Found {
  const run = new Run(from, files, values, new Set(Object.keys(values)));
  let items: Json[] = [];
  try {
    if (!isProps(q)) fail('A query is a mapping');
    items = evaluate(run, q as unknown as Props);
  } catch (e) {
    run.warn(firstLine(e));
  }
  return {
    items,
    refs: [...run.refs.keys()],
    granted: Object.fromEntries(run.refs),
    deps: run.deps(),
    problems: run.problems,
  };
}

/** Evaluates named sources written in the file `from`, in order. */
export function loadSources(
  sources: Record<string, Source>,
  from: string,
  files: Snapshot,
  values: Props = {},
): Loaded {
  const scope: Props = { ...values };
  const run = new Run(from, files, scope);
  const out: Props = {};
  for (const [name, s] of Object.entries(sources)) {
    run.name = name;
    let v: Json;
    try {
      v =
        typeof s === 'string'
          ? direct(run, s)
          : evaluate(run, s as unknown as Props);
    } catch (e) {
      run.warn(firstLine(e));
      v = typeof s === 'string' ? null : [];
    }
    put(out, name, v);
    put(scope, name, v);
    run.known.add(name);
  }
  return {
    values: out,
    refs: [...run.refs.keys()],
    granted: Object.fromEntries(run.refs),
    deps: run.deps(),
    problems: run.problems,
    uses: [...run.uses],
  };
}

/** Evaluates the `data` of the document at `path`. */
export function load(
  d: Doc | string,
  path: string,
  files: Snapshot,
  values: Props = {},
): Loaded {
  const doc = asDoc(d);
  return loadSources(sourcesOf(doc), path, files, {
    ...defaults(doc.state),
    ...values,
  });
}

/** Like `load`, reading from a host only the files it needs. */
export async function loadFrom(
  host: HostFiles,
  d: Doc | string,
  path: string,
  values: Props = {},
): Promise<Loaded> {
  const doc = asDoc(d);
  const sources = sourcesOf(doc);
  if (!Object.keys(sources).length)
    return load(doc, path, snapshot({}), values);
  const list = await host.list();
  const revs = new Map(list.map((f) => [f.path, f.rev]));
  const texts = new Map<string, string | undefined>();
  for (;;) {
    const want = new Set<string>();
    const out = load(
      doc,
      path,
      {
        paths: () => revs.keys(),
        rev: (p) => revs.get(p),
        text: (p) => {
          if (!texts.has(p)) want.add(p);
          return texts.get(p);
        },
      },
      values,
    );
    if (!want.size) return out;
    const todo = [...want];
    for (let i = 0; i < todo.length; i += 16)
      await Promise.all(
        todo.slice(i, i + 16).map(async (p) => {
          texts.set(
            p,
            await host.read(p).then(
              (f) => f.text,
              () => undefined,
            ),
          );
        }),
      );
  }
}
