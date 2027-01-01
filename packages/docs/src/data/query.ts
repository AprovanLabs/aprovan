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
import { blocksOf, isBlock, parse, textOf, type Doc, type Node } from '../parse.js';
import { encodePath, formatRef, resolveRef } from '../refs.js';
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
  placeholders,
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
import { importedFile, importsOf } from '../pack/manifest.js';
import { propsOf, isCore } from '../blocks.js';
import { revOf } from '../rev.js';
import { adapterFor, readFile, typedData } from '../typed/index.js';
import { shellOf } from '../typed/model.js';
import { builtinData, suffixType, typedStem } from '../typed/names.js';
import type { Evaluation, Evaluator, Job, Placement, TypedFile } from '../typed/types.js';
import { computes, outputKey } from '../widgetdef/index.js';
import { natural, readData, select } from './read.js';

export const LIMITS = {
  results: 1000,
  candidates: 10_000,
  patterns: 500,
  content: 4 * 1024 * 1024,
  depth: 8,
  rounds: 16,
  jobs: 20,
};

/** Files held in memory. */
export interface Snapshot {
  paths(): Iterable<string>;
  /** The text of a file, or undefined when it can't be read. */
  text(path: string): string | undefined;
  /** Lets parsed files be reused while their revision holds. */
  rev?(path: string): string | undefined;
  /** A finished evaluation. On a miss the job is recorded for `loadAsync`. */
  evaluated?(job: Job): Evaluation | undefined;
  /** Whether an evaluator of this kind is available. */
  evaluates?(kind: Job['kind']): boolean;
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
  type?: string;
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
  /** Values the file itself adds to its scope. */
  derived?: Props;
  /** Computed outputs by placement id. */
  outputs?: Record<string, Props>;
}

export interface Evaluated extends Loaded {
  derived: Props;
  outputs: Record<string, Props>;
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
  type?: string;
}
type Parsed =
  | { info: Info }
  | { data: Json; file?: TypedFile }
  | { error: string };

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
      const file = builtinData(path) ? typedData(path, text) : undefined;
      if (file && !file.problems.some((x) => x.code === 'syntax')) out = { data: file.content, file };
      else {
        const data = readData(path, text);
        const other = !file && suffixType(path) ? typedData(path, text) : undefined;
        out = other ? { data, file: other } : { data };
      }
    } catch (e) {
      out = { error: firstLine(e) };
    }
  } else {
    const doc = parse(text);
    const { id, title, summary, tags } = describe(doc);
    const typed = suffixType(path) ? readFile(path, text, doc) : undefined;
    out = {
      info: {
        ...(id ? { id } : {}),
        title,
        summary,
        tags,
        words: countWords(doc.children),
        meta: doc.meta,
        body: bodyOf(doc),
        ...(typed && typed.type !== 'document' ? { type: typed.type } : {}),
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

/** Shared by one evaluation and the files it reads through. */
class Shared {
  jobs = new Map<string, Job>();
  done = new Map<string, Inner>();
}
interface Inner {
  file: TypedFile;
  values: Props;
  e?: Evaluation;
  deps: Deps;
  problems: string[];
  /** True while the file's own evaluation is pending. */
  pending?: boolean;
}

class Run {
  /** Files being evaluated, outermost first. */
  trail: string[] = [];
  sources: Record<string, Source> = {};
  source?: string;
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
    readonly shared: Shared = new Shared(),
  ) {
    this.trail = [from];
  }
  absorb(d: Deps): void {
    for (const f of d.files) this.files.add(f);
    for (const f of d.folders) this.folders.add(f);
  }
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
  if (isMarkdown(kind) || (kind === 'data' && (content || suffixType(path)))) {
    run.files.add(path);
    const p = parsed(run.snap, path);
    if (p && 'data' in p && p.file) {
      const d = adapterFor(p.file).describe(p.file);
      r.type = p.file.type;
      r.name = nameOf(typedStem(path));
      if (d.id) r.id = d.id;
      r.title = d.title || r.name;
      r.summary = d.summary;
      r.tags = d.tags;
      r.meta = p.file.meta;
      if (content) {
        const c = run.spend(adapterFor(p.file).read(p.file, '') ?? null);
        if (c !== undefined) r.content = c;
      }
    } else if (p && 'info' in p) {
      const i = p.info;
      if (i.type) r.type = i.type;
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
  if (t.path === run.from && ref.trim().startsWith('#')) {
    if (run.source === undefined && !run.has(t.path))
      fail(`${ref} names a place in this file, which isn't available here`);
    return { path: t.path, hash: t.hash ?? '' };
  }
  run.files.add(t.path);
  if (!run.has(t.path)) fail(`There is no file ${t.path}`);
  return { path: t.path, hash: t.hash ?? '' };
}

// ---- Typed files and computed outputs ----

const textAt = (run: Run, path: string): string | undefined =>
  path === run.from && run.source !== undefined ? run.source : run.snap.text(path);

const stamp = (run: Run, path: string, text: string): string =>
  (path === run.from && run.source !== undefined ? undefined : run.snap.rev?.(path)) ??
  revOf(text);

/** A finished evaluation, or undefined after recording the job. */
function evaluated(run: Run, job: Job): Evaluation | undefined {
  const hit = run.snap.evaluated?.(job);
  if (!hit) run.shared.jobs.set(job.key, job);
  return hit;
}

function evaluateFile(run: Run, f: TypedFile, values: Props): Evaluation | undefined {
  const a = adapterFor(f);
  if (!a.evaluates?.(f) || !run.snap.evaluates?.('sheet')) return undefined;
  return evaluated(run, {
    key: `sheet:${f.path}:${stamp(run, f.path, f.source)}:${revOf(JSON.stringify(values))}`,
    kind: 'sheet',
    path: f.path,
    source: f.source,
    inputs: values,
  });
}

const pending = (run: Run, f: TypedFile, e: Evaluation | undefined): boolean =>
  !e && Boolean(run.snap.evaluates?.('sheet')) && Boolean(adapterFor(f).evaluates?.(f));

/** The values a typed file adds to its own scope. */
function derivedOf(run: Run, f: TypedFile, got: Props, quiet = false): { derived?: Props; pending: boolean } {
  const a = adapterFor(f);
  const names = a.derives?.(f) ?? [];
  if (!names.length && !a.evaluates?.(f)) return { pending: false };
  const e = evaluateFile(run, f, got);
  const derived: Props = {};
  for (const n of names) {
    if (Object.hasOwn(run.values, n)) {
      if (!quiet) run.warn(`${n} is used twice`);
    }
    else put(derived, n, (e ? own(e.values, n) : a.read(f, n)) ?? null);
  }
  for (const [k, v] of Object.entries(e?.values ?? {}))
    if (!Object.hasOwn(run.values, k)) put(derived, k, v);
  if (!quiet) for (const m of e?.problems ?? []) run.warn(m);
  return { derived, pending: pending(run, f, e) };
}

/** Whether any of these props reads one of the file's derived names. */
function readsDerived(f: TypedFile, props: Props): boolean {
  if (f.doc) return false;
  const deps = reads(props);
  if (!deps.size) return false;
  const a = adapterFor(f);
  return (a.derives?.(f) ?? []).some((n) => deps.has(n)) ||
    (Boolean(a.evaluates?.(f)) && [...deps].some((n) => !Object.hasOwn(f.state, n)));
}

/** Another file with its own data loaded. */
function inner(run: Run, f: TypedFile): Inner {
  if (run.trail.includes(f.path))
    fail(`${[...run.trail, f.path].join(' → ')} reads itself in a circle`);
  if (run.trail.length > LIMITS.depth) fail(`Data passes through more than ${LIMITS.depth} files`);
  let hit = run.shared.done.get(f.path);
  if (!hit) {
    const sources = sourcesOf(shellOf(f));
    const scope: Props = { ...defaults(f.state) };
    const sub = new Run(f.path, run.snap, scope, new Set(), run.shared);
    sub.trail = [...run.trail, f.path];
    sub.source = f.source;
    sub.budget = run.budget;
    const values = fill(sub, sources);
    run.budget = sub.budget;
    const e = evaluateFile(sub, f, values);
    hit = {
      file: f,
      values: { ...(e?.values ?? {}), ...scope },
      ...(e ? { e } : {}),
      deps: sub.deps(),
      problems: [...sub.problems.map((p) => `${f.path}: ${p.message}`), ...(e?.problems ?? [])],
      ...(pending(sub, f, e) ? { pending: true } : {}),
    };
    run.shared.done.set(f.path, hit);
  }
  run.absorb(hit.deps);
  for (const m of hit.problems) run.warn(m);
  return hit;
}

function typedAt(run: Run, f: TypedFile, hash: string): Json {
  const a = adapterFor(f);
  if (hash && !hash.startsWith('/') && !run.snap.evaluates?.('widget')) {
    const id = hash.split('.')[0]!;
    if (a.derives && !a.derives(f).includes(id) && a.blocks(f).some((b) => b.id === id))
      fail(`#${hash} is a widget's result, which can't be computed here`);
  }
  if (f.path === run.from)
    fail(`#${hash} is in this same file. Use $${hash.split(/[!.]/u)[0]} in props`);
  const i = inner(run, f);
  if (a.evaluates?.(f) && !i.e && run.snap.evaluates?.('sheet')) return null;
  const v = a.read(f, hash, i.e);
  if (v === undefined) return fail(`${f.path} has nothing at #${hash}`);
  if (!i.e && a.evaluates?.(f)) run.warn(`${f.path} can't be calculated here`);
  return v;
}

/** The widget job behind a placement, when its widget computes. */
function widgetJob(run: Run, f: TypedFile, p: Placement, values: Props): Job | undefined {
  if (!run.snap.evaluates?.('widget')) return undefined;
  const b = p.block;
  let ref: string | undefined;
  if (b.name === 'Embed') {
    const of = own(b.props, 'of');
    ref = typeof of === 'string' ? of : undefined;
  } else if (!isCore(b.name)) {
    const imp = importsOf(f.path, f.meta, {
      text: (m) => {
        if (!run.has(m)) return undefined;
        run.files.add(m);
        return run.snap.text(m);
      },
    });
    ref = importedFile(own(imp, b.name));
  }
  if (!ref) return undefined;
  const t = resolveRef(f.path, ref);
  if (t.type !== 'local' || kindOf(t.path) !== 'widget' || !run.has(t.path)) return undefined;
  const source = run.snap.text(t.path);
  if (source === undefined || !computes(source, p)) return undefined;
  run.files.add(t.path);
  const inputs = propsOf(b, values);
  if (b.name === 'Embed') delete inputs['of'];
  // A control that feeds this widget changes its result.
  if (run.trail.length === 1)
    for (const dep of reads(b.props))
      if (Object.hasOwn(f.state, dep) && !f.state[dep]!.saved) run.uses.add(dep);
  return {
    key: `widget:${t.path}:${stamp(run, t.path, source)}:${revOf(JSON.stringify(inputs))}`,
    kind: 'widget',
    path: f.path,
    widget: t.path,
    source,
    inputs,
    placement: p,
  };
}

function outputsOf(run: Run, job: Job): Props | undefined {
  const e = evaluated(run, job);
  if (!e) return undefined;
  for (const m of e.problems) run.warn(m);
  return e.values;
}

/** Widget outputs a fragment names, or undefined when it names none. */
function outputAt(run: Run, path: string, hash: string): Json | undefined {
  if (!hash || hash.startsWith('/') || !run.snap.evaluates?.('widget')) return undefined;
  const [id, ...rest] = hash.split('.');
  const text = textAt(run, path);
  if (text === undefined || !text.includes(id!)) return undefined;
  const f = readFile(path, text);
  if (!f || f.type === 'whiteboard') return undefined;
  const p = id ? adapterFor(f).blocks(f).find((x) => x.id === id) : undefined;
  if (!p) return undefined;
  let values: Props;
  let at = run;
  let wait = false;
  if (path === run.from) {
    values = run.values;
    for (const dep of reads(p.block.props))
      if (Object.hasOwn(run.sources, dep) && !run.known.has(dep))
        fail(`#${hash} reads ${dep}, which must come before ${run.name}`);
    if (readsDerived(f, p.block.props) && widgetJob(run, f, p, values)) {
      // The file as it stands with the entries before this one.
      const earlier: Props = {};
      for (const k of Object.keys(run.sources)) if (run.known.has(k)) put(earlier, k, own(run.values, k) ?? null);
      const d = derivedOf(run, f, earlier, true);
      values = { ...d.derived, ...run.values };
      wait = d.pending;
    }
  } else {
    const i = inner(run, f);
    values = i.values;
    at = new Run(path, run.snap, values, new Set(), run.shared);
    wait = Boolean(i.pending) && readsDerived(f, p.block.props);
  }
  const job = widgetJob(at, f, p, values);
  if (at !== run) run.absorb(at.deps());
  if (!job) return undefined;
  if (wait) return null;
  const out = outputsOf(run, job);
  if (!out) return null;
  const v = rest.length ? lookup(out, rest.join('.')) : out;
  return v === undefined ? fail(`#${hash} names no output`) : v;
}

function reads(v: Json, out = new Set<string>()): Set<string> {
  if (typeof v === 'string') {
    const p = bindingOf(v);
    if (p) out.add(rootOf(p));
    else for (const x of placeholders(v)) out.add(rootOf(x.path));
  } else if (Array.isArray(v)) v.forEach((x) => reads(x, out));
  else if (isProps(v)) Object.values(v).forEach((x) => reads(x, out));
  return out;
}

function dataAt(run: Run, path: string, hash: string): Json {
  const computed = outputAt(run, path, hash);
  if (computed !== undefined) return computed;
  if (kindOf(path) !== 'data') fail(`${path} is not a JSON or YAML file`);
  if (path === run.from && run.source !== undefined) {
    const f = typedData(path, run.source);
    if (f) return typedAt(run, f, hash);
  }
  const p = parsed(run.snap, path);
  if (!p) return fail(`${path} can't be read`);
  if ('error' in p) return fail(p.error);
  if ('data' in p && p.file) return typedAt(run, p.file, hash);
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
  const computed = outputAt(run, path, hash);
  if (computed !== undefined) return run.spend(computed) ?? null;
  if (path === run.from && !run.has(path)) fail(`${ref} names nothing computed in this file`);
  const r = record(run, path, true);
  if (hash) {
    const doc = parse(textAt(run, path) ?? '');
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
  return runQuery(q, from, files, values, new Shared());
}

function runQuery(q: Query, from: string, files: Snapshot, values: Props, shared: Shared): Found {
  const run = new Run(from, files, values, new Set(Object.keys(values)), shared);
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

function fill(run: Run, sources: Record<string, Source>): Props {
  run.sources = sources;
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
    put(run.values, name, v);
    run.known.add(name);
  }
  run.name = '';
  return out;
}

const loadedOf = (run: Run, values: Props): Loaded => ({
  values,
  refs: [...run.refs.keys()],
  granted: Object.fromEntries(run.refs),
  deps: run.deps(),
  problems: run.problems,
  uses: [...run.uses],
});

/** Evaluates named sources written in the file `from`, in order. */
export function loadSources(
  sources: Record<string, Source>,
  from: string,
  files: Snapshot,
  values: Props = {},
): Loaded {
  const run = new Run(from, files, { ...values });
  return loadedOf(run, fill(run, sources));
}

interface Opened {
  doc: Doc;
  source: string;
  file?: TypedFile;
}

function open(d: Doc | string, path: string): Opened {
  if (typeof d === 'string' && kindOf(path) === 'data') {
    const file = typedData(path, d);
    if (file) return { doc: shellOf(file), source: d, file };
  }
  const doc = asDoc(d);
  return { doc, source: doc.source };
}

function runLoad(o: Opened, path: string, files: Snapshot, values: Props, shared: Shared, outputs = false): Loaded {
  const run = new Run(path, files, { ...defaults(o.doc.state), ...values }, new Set(), shared);
  run.source = o.source;
  const got = fill(run, sourcesOf(o.doc));
  const { derived, pending: wait } = o.file ? derivedOf(run, o.file, got) : { derived: undefined, pending: false };
  for (const [k, v] of Object.entries(derived ?? {})) put(run.values, k, v);
  let computed: Record<string, Props> | undefined;
  if (outputs && files.evaluates?.('widget')) {
    computed = {};
    const f = o.file ?? readFile(path, o.source, o.doc);
    if (f)
      for (const p of adapterFor(f).blocks(f)) {
        try {
          const job = widgetJob(run, f, p, run.values);
          if (wait && readsDerived(f, p.block.props)) continue;
          const e = job && evaluated(run, job);
          // The placement shows its own failure. Only a limit is told here.
          if (e && e.problems.includes(TOO_MUCH) && !run.problems.some((x) => x.message === TOO_MUCH)) run.warn(TOO_MUCH);
          if (e) put(computed, outputKey(p.id, p.block), e.values);
        } catch (e) {
          run.warn(firstLine(e));
        }
      }
  }
  return {
    ...loadedOf(run, got),
    ...(derived ? { derived } : {}),
    ...(computed ? { outputs: computed } : {}),
  };
}

/** Evaluates the `data` of the document or typed file at `path`. */
export function load(
  d: Doc | string,
  path: string,
  files: Snapshot,
  values: Props = {},
): Loaded {
  return runLoad(open(d, path), path, files, values, new Shared());
}

export interface EvalCache {
  get(key: string): Evaluation | undefined;
  set(key: string, e: Evaluation): void;
}

export interface EvalOptions {
  evaluators?: Partial<Record<Job['kind'], Evaluator>>;
  cache?: EvalCache;
  /** Also compute the outputs of this file's own placements. */
  outputs?: boolean;
}

/** A cache of the most recent evaluations. */
export function evalCache(max = 200): EvalCache {
  const m = new Map<string, Evaluation>();
  return {
    get: (k) => m.get(k),
    set: (k, e) => {
      if (m.size >= max) m.delete(m.keys().next().value!);
      m.set(k, e);
    },
  };
}

const TOO_MUCH = 'There is too much to compute here';
const failed = (why: string): Evaluation => ({ values: {}, read: () => null, problems: [why] });

async function rounds<T>(files: Snapshot, o: EvalOptions, pass: (s: Snapshot, sh: Shared) => T): Promise<T> {
  const ev = o.evaluators ?? {};
  const here = new Map<string, Evaluation>();
  const snap: Snapshot = {
    paths: () => files.paths(),
    text: (p) => files.text(p),
    ...(files.rev ? { rev: (p: string) => files.rev!(p) } : {}),
    evaluates: (k) => Boolean(ev[k]),
    evaluated: (j) => here.get(j.key) ?? o.cache?.get(j.key),
  };
  let widgets = 0;
  for (let n = 0; ; n++) {
    const shared = new Shared();
    const out = pass(snap, shared);
    if (!shared.jobs.size) return out;
    await Promise.all(
      [...shared.jobs.values()].map(async (job) => {
        if (n >= LIMITS.rounds || (job.kind === 'widget' && ++widgets > LIMITS.jobs)) {
          here.set(job.key, failed(TOO_MUCH));
          return;
        }
        try {
          const e = await ev[job.kind]!(job);
          here.set(job.key, e);
          o.cache?.set(job.key, e);
        } catch {
          here.set(job.key, failed(job.kind === 'widget' ? "A widget's result couldn't be computed" : `${job.path} couldn't be calculated`));
        }
      }),
    );
  }
}

/** Whether loading this file may need an evaluator. */
export function needsEvaluation(d: Doc | string, path: string, files: Snapshot, values: Props = {}): boolean {
  const shared = new Shared();
  runLoad(open(d, path), path, {
    paths: () => files.paths(),
    text: (p) => files.text(p),
    ...(files.rev ? { rev: (p: string) => files.rev!(p) } : {}),
    evaluates: () => true,
  }, values, shared, true);
  return shared.jobs.size > 0;
}

/** Like `load`, running the evaluations it needs. */
export async function loadAsync(
  d: Doc | string,
  path: string,
  files: Snapshot,
  values: Props = {},
  o: EvalOptions = {},
): Promise<Evaluated> {
  const opened = open(d, path);
  const r = await rounds(files, o, (s, sh) => runLoad(opened, path, s, values, sh, o.outputs));
  return { ...r, derived: r.derived ?? {}, outputs: r.outputs ?? {} };
}

/** Like `query`, running the evaluations it needs. */
export const queryAsync = (q: Query, from: string, files: Snapshot, values: Props = {}, o: EvalOptions = {}): Promise<Found> =>
  rounds(files, o, (s, sh) => runQuery(q, from, s, values, sh));

/** One value of a file, as `data` would read it. */
export async function readAsync(path: string, fragment: string, files: Snapshot, o: EvalOptions = {}): Promise<{ value: Json; problems: string[] }> {
  const from = '\0';
  const r = await rounds(files, o, (s, sh) => {
    const run = new Run(from, s, {}, new Set(), sh);
    const values = fill(run, { value: `/${encodePath(path)}${fragment ? `#${encodeURIComponent(fragment)}` : ''}` });
    return loadedOf(run, values);
  });
  return { value: r.values['value'] ?? null, problems: r.problems.map((p) => p.message) };
}

/** Like `load`, reading from a host only the files it needs. */
export async function loadFrom(
  host: HostFiles,
  d: Doc | string,
  path: string,
  values: Props = {},
  o: EvalOptions = {},
): Promise<Loaded> {
  const opened = open(d, path);
  const sources = sourcesOf(opened.doc);
  const computesHere = opened.file || (o.outputs && o.evaluators?.widget);
  if (!Object.keys(sources).length && !computesHere)
    return load(d, path, snapshot({}), values);
  const list = await host.list();
  const revs = new Map(list.map((f) => [f.path, f.rev]));
  const texts = new Map<string, string | undefined>();
  const opts = { ...o, cache: o.cache ?? evalCache() };
  for (;;) {
    const want = new Set<string>();
    const snap: Snapshot = {
      paths: () => revs.keys(),
      rev: (p) => revs.get(p),
      text: (p) => {
        if (!texts.has(p)) want.add(p);
        return texts.get(p);
      },
    };
    let out = runLoad(opened, path, o.evaluators ? { ...snap, evaluates: (k) => Boolean(o.evaluators![k]) } : snap, values, new Shared(), o.outputs);
    if (!want.size && o.evaluators) out = await rounds(snap, opts, (s, sh) => runLoad(opened, path, s, values, sh, o.outputs));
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

/**
 * Whether the placement `id` in a file reads data, derived values, or an
 * item drawn from them. Undefined when the file has no such placement.
 */
export function boundAt(path: string, source: string, id: string): boolean | undefined {
  const f = readFile(path, source);
  if (!f) return undefined;
  if (f.type === 'whiteboard') return false;
  const a = adapterFor(f);
  const p = a.blocks(f).find((x) => x.id === id);
  if (!p) return undefined;
  const names = new Set([...Object.keys(sourcesOf(shellOf(f))), ...(a.derives?.(f) ?? [])]);
  const hit = (v: Json): boolean =>
    [...reads(v)].some((n) => names.has(n) || (n !== 'item' && !Object.hasOwn(f.state, n) && Boolean(a.evaluates?.(f))));
  if (hit(p.block.props)) return true;
  if (!f.doc || !reads(p.block.props).has('item')) return false;
  const all = blocksOf(f.doc.children);
  const node = all.find((b) => b.id === id);
  return Boolean(
    node && all.some((b) => b.name === 'Each' && b.start <= node.start && b.end >= node.end && hit(b.props)),
  );
}
