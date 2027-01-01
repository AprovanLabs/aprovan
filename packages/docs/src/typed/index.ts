// Typed files: recognition, the registry of types, and dispatch.
import type { Schema } from '../blocks.js';
import { wholeFile, type Merged } from '../conflict.js';
import { kindOf } from '../files.js';
import { firstLine, isProps, own, put, type Json, type Props } from '../json.js';
import { followGlobs, followRef, type MoveOptions, type Ref } from '../links.js';
import type { Moves } from '../moves.js';
import { isManifest, manifestRefs, relinkManifest } from '../pack/manifest.js';
import { parse, VERSION, type Doc, type Problem } from '../parse.js';
import { readState } from '../values.js';
import { builtins } from './builtin.js';
import { declared } from './declared.js';
import { copy, fail, problem, readRoot, rewrite, setAt, steps } from './model.js';
import { builtinData, encodingOf, RESERVED_TYPES, suffixType, TYPE_NAME, type Encoding } from './names.js';
import type { Patch, TypeAdapter, TypeDef, TypedFile } from './types.js';

export * from './types.js';
export { encodingOf, SHARED_KEYS, suffixType, typedStem, type Encoding } from './names.js';
export { asBlock, declared, keyConflict, mergedOf, plainValue, ITEM_ID, MAX_PLACEMENTS } from './declared.js';
export { markdownAdapter } from './native.js';
export { pointer, rootOfFile, shellOf } from './model.js';

let built: Map<string, TypeAdapter> | undefined;
const owners = new Map<string, Map<string, TypeAdapter>>();
const unknown = new Map<string, TypeAdapter>();

const core = (): Map<string, TypeAdapter> =>
  (built ??= new Map(builtins().map((a) => [a.def.name, a])));

function registered(name: string): TypeAdapter | undefined {
  const b = core().get(name);
  if (b) return b;
  for (const set of owners.values()) {
    const a = set.get(name);
    if (a) return a;
  }
  return undefined;
}

const whole = (n: unknown): n is number => Number.isInteger(n) && (n as number) >= 1;

function checkSchema(s: unknown, depth: number, budget: { n: number }): void {
  if (!isProps(s)) fail('A schema is an object');
  if (depth > 12 || --budget.n < 0) fail('The schema is too large');
  const x = s as Schema;
  if (x.key !== undefined && typeof x.key !== 'string') fail('key names a field');
  for (const c of Object.values(x.properties ?? {})) checkSchema(c, depth + 1, budget);
  if (x.items) checkSchema(x.items, depth + 1, budget);
  if (isProps(x.additionalProperties)) checkSchema(x.additionalProperties, depth + 1, budget);
  for (const c of x.anyOf ?? []) checkSchema(c, depth + 1, budget);
}

/** Checks a declaration and returns a copy. Throws when unusable. */
export function readTypeDef(raw: unknown): TypeDef {
  if (!isProps(raw)) return fail('A type declaration is an object');
  const d = copy(raw) as unknown as TypeDef;
  if (typeof d.name !== 'string' || !TYPE_NAME.test(d.name)) fail('A type name is lowercase letters, digits, and dashes');
  if (RESERVED_TYPES.has(d.name)) fail(`${d.name} is reserved`);
  if (typeof d.label !== 'string' || !d.label.trim() || d.label.length > 24) fail('label is at most 24 characters');
  if (!whole(d.version) || (d.oldest !== undefined && (!whole(d.oldest) || d.oldest > d.version)))
    fail('version and oldest are whole numbers');
  if (!['md', 'yaml', 'json'].includes(d.encoding)) fail('encoding is md, yaml, or json');
  checkSchema(d.schema, 0, { n: 500 });
  if (d.exposes !== undefined && !(Array.isArray(d.exposes) && d.exposes.every((k) => typeof k === 'string')))
    fail('exposes is a list of keys');
  if (d.template !== undefined && !isProps(d.template)) fail('template is an object');
  return d;
}

/** Replaces the types one owner, such as an extension, declares. */
export function registerTypes(owner: string, defs: (TypeDef | TypeAdapter)[]): void {
  const set = new Map<string, TypeAdapter>();
  for (const d of defs) {
    const a = 'def' in d && typeof d.read === 'function' ? (d as TypeAdapter) : declared(readTypeDef(d));
    if (RESERVED_TYPES.has(a.def.name)) fail(`${a.def.name} is reserved`);
    set.set(a.def.name, a);
  }
  if (set.size) owners.set(owner, set);
  else owners.delete(owner);
  recent.clear();
}

/** Every registered type. */
export function types(): TypeDef[] {
  const out = new Map([...core()].map(([k, a]) => [k, a.def]));
  for (const set of owners.values()) for (const [k, a] of set) if (!out.has(k)) out.set(k, a.def);
  return [...out.values()];
}

export const adapterNamed = registered;

const fits = (a: TypeAdapter, enc: Encoding): boolean => (a.def.encoding === 'md') === (enc === 'md');

function adapter(name: string, enc: Encoding): TypeAdapter | undefined {
  const a = registered(name);
  return a && fits(a, enc) ? a : undefined;
}

export function adapterFor(f: TypedFile): TypeAdapter {
  const a = adapter(f.type, f.encoding);
  if (a) return a;
  const k = `${f.type}.${f.encoding === 'md' ? 'md' : 'data'}`;
  let u = unknown.get(k);
  if (!u) {
    u = declared({ name: f.type, label: f.type, version: 1, encoding: f.encoding, schema: { type: 'object' } });
    unknown.set(k, u);
  }
  return u;
}

const claims = (root: Props, t: string): boolean => whole(own(root, 'doc')) && isProps(own(root, t));

/** The type of a file. Without text, only built-in types are known. */
export function typeOf(path: string, text?: string): string | undefined {
  const kind = kindOf(path);
  if (kind === 'deck') return 'deck';
  if (kind === 'whiteboard') return 'whiteboard';
  const t = suffixType(path);
  const fallback = kind === 'document' ? 'document' : undefined;
  if (!t) return fallback;
  if (builtinData(path)) return t;
  if (text === undefined || !text.includes(t)) return fallback;
  try {
    const root = kind === 'document' ? parse(text).meta : readRoot(text, encodingOf(path)!);
    return claims(root, t) ? t : fallback;
  } catch {
    return fallback;
  }
}

const recent = new Map<string, TypedFile>();

/** Reads any typed file. Undefined for files without a type. */
export function readFile(path: string, text: string, given?: Doc): TypedFile | undefined {
  const kind = kindOf(path);
  if (kind === 'whiteboard')
    return { path, type: 'whiteboard', encoding: 'json', source: text, meta: {}, content: {}, state: {}, readOnly: false, known: true, problems: [] };
  const enc = encodingOf(path);
  if (!enc) return undefined;
  const t = suffixType(path);
  let root: Props = {};
  let doc: Doc | undefined;
  const problems: Problem[] = [];
  let broken = false;
  if (enc === 'md') {
    doc = given ?? parse(text);
    root = doc.meta;
    problems.push(...doc.problems);
  } else {
    if (!t) return undefined;
    const key = `${path}\0${text}`;
    const hit = recent.get(key);
    if (hit) return hit;
    try {
      root = readRoot(text, enc);
    } catch (e) {
      if (!builtinData(path)) return undefined;
      broken = true;
      problems.push(problem('syntax', `${path} can't be read: ${firstLine(e)}`));
    }
  }
  const type = t && (builtinData(path) || claims(root, t)) ? t : kind === 'deck' ? 'deck' : doc ? 'document' : undefined;
  if (!type) return undefined;
  const a = adapter(type, enc);
  const meta: Props = {};
  const inner = type === 'document' ? undefined : own(root, type);
  for (const [k, v] of Object.entries(root)) if (k !== type || type === 'document') put(meta, k, v);
  if (inner !== undefined && !isProps(inner) && !doc) {
    broken = true;
    problems.push(problem('props', `${type} must be a mapping`));
  }
  const content = isProps(inner) ? inner : {};
  let readOnly = broken || Boolean(doc?.readOnly);
  let state = doc?.state ?? {};
  if (!doc) {
    const v = own(root, 'doc');
    if (v !== undefined && !whole(v)) problems.push(problem('version', 'doc must be a whole number, 1 or more'));
    else if (whole(v) && v > VERSION) {
      readOnly = true;
      problems.push(problem('newer-version', `This file uses version ${v} of the format and opens read-only`, 'warning'));
    }
    state = readState(own(root, 'state'), (m) => problems.push(problem('frontmatter', m)));
  }
  const cv = own(content, 'version') ?? 1;
  if (a && isProps(inner)) {
    if (!whole(cv)) problems.push(problem('version', `${type}.version must be a whole number`));
    else if (cv > a.def.version || cv < (a.def.oldest ?? a.def.version)) {
      readOnly = true;
      problems.push(problem('newer-version', `${a.def.label} version ${cv} opens read-only here`, 'warning'));
    }
  }
  const f: TypedFile = { path, type, encoding: enc, source: text, meta, content, state, readOnly, known: Boolean(a), problems, ...(doc ? { doc } : {}) };
  if (!doc) {
    if (recent.size > 30) recent.delete(recent.keys().next().value!);
    recent.set(`${path}\0${text}`, f);
  }
  return f;
}

/** A typed JSON or YAML file. */
export const typedData = (path: string | undefined, text: string): TypedFile | undefined =>
  path !== undefined && kindOf(path) === 'data' && suffixType(path) ? readFile(path, text) : undefined;

/** The file and adapter existing functions hand over to. */
export function handled(path: string | undefined, text: string): { f: TypedFile; a: TypeAdapter } | undefined {
  if (path === undefined) return undefined;
  const kind = kindOf(path);
  if (kind !== 'deck' && !(suffixType(path) && (kind === 'data' || kind === 'document'))) return undefined;
  if (kind === 'deck' && !text.includes('deck')) return undefined;
  const f = readFile(path, text);
  if (!f || f.type === 'document') return undefined;
  const a = adapterFor(f);
  if (f.doc && !a.handles?.(f)) return undefined;
  return { f, a };
}

// ---- Conveniences for hosts ----

export function patchFile(path: string, text: string, p: Patch): string {
  const f = readFile(path, text) ?? fail(`${path} takes no patch`);
  if (!isProps(p)) fail('A patch is { set, remove }');
  return adapterFor(f).patch(f, p);
}

export function setFileMeta(path: string, text: string, changes: Record<string, Json | undefined>): string {
  const f = readFile(path, text) ?? fail(`${path} has no shared keys`);
  return adapterFor(f).setMeta(f, changes);
}

/** The source of a new file of a registered type. */
export function createFile(type: string, path: string, title: string): string {
  return (registered(type) ?? fail(`There is no type ${type}`)).create(path, title);
}

/** Every reference a file holds, whatever its type. */
export function fileRefs(path: string, text: string): Ref[] {
  if (isManifest(path)) return manifestRefs(text);
  const f = readFile(path, text);
  return f ? adapterFor(f).refs(f) : [];
}

export function relinkFile(path: string, text: string, to: (r: Ref) => string | undefined): string {
  if (isManifest(path)) return relinkManifest(path, text, to);
  const f = readFile(path, text);
  return f ? adapterFor(f).relink(f, to) : text;
}

/** `followMoves` for any typed file or manifest. */
export function followFileMoves(path: string, text: string, moves: Moves, o: MoveOptions = {}): string {
  const out = relinkFile(path, text, followRef(path, moves, o));
  const f = typedData(path, out);
  if (!f || f.readOnly) return out;
  const data = followGlobs(own(f.meta, 'data'), path, moves);
  return data === undefined ? out : adapterFor(f).setMeta(f, { data });
}

// ---- Dispatch targets ----

const versionOf = (f: TypedFile): string => `${String(own(f.meta, 'doc') ?? 1)}/${String(own(f.content, 'version') ?? 1)}`;

export function mergeTyped(path: string | undefined, base: string, mine: string, theirs: string): Merged | undefined {
  const m = handled(path, mine);
  if (!m) return undefined;
  const [b, t] = [handled(path, base), handled(path, theirs)];
  if (!b || !t || [b, m, t].some((x) => x.f.readOnly) || new Set([b, m, t].map((x) => versionOf(x.f))).size > 1)
    return wholeFile(base, mine, theirs);
  return m.a.merge(b.f, m.f, t.f);
}

/** Applies chosen values at JSON Pointers. */
export function settlePointers(text: string, chosen: Map<string, string>, path?: string): string {
  if (!chosen.size) return text;
  let enc = path === undefined ? undefined : encodingOf(path);
  if (!enc) {
    try {
      JSON.parse(text);
      enc = 'json';
    } catch {
      enc = 'yaml';
    }
  }
  const root = readRoot(text, enc);
  // Removals from lists go last and from the end, so indexes hold.
  const all = [...chosen].sort(([a, x], [b, y]) => {
    if (!x !== !y) return x ? -1 : 1;
    if (x) return 0;
    const [p, q] = [Number(steps(a).at(-1)), Number(steps(b).at(-1))];
    return (q || 0) - (p || 0);
  });
  for (const [k, raw] of all) {
    let v: Json | undefined;
    if (raw.trim())
      try {
        v = JSON.parse(raw) as Json;
      } catch {
        v = raw;
      }
    setAt(root, k, v);
  }
  const f = typedData(path, text);
  const w = f && adapterFor(f).write;
  return w ? w(f, root) : rewrite(text, enc, root);
}
