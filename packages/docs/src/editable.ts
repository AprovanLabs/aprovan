// Inputs a widget lets people change, saved back into the file that
// embeds it.
import type { AnswerOptions, Value } from './answer.js';
import { kindFor, setValues } from './answers.js';
import {
  check,
  defOf,
  formatOf,
  isCore,
  type Schema,
  type SchemaType,
} from './blocks.js';
import {
  blockIn,
  bump,
  live,
  MAX_EMBED_PROPS,
  parseBoard,
  writeBoard,
} from './board/model.js';
import { editable as openDoc, updateBlock } from './edit.js';
import { isMarkdown } from './files.js';
import {
  DocError,
  equal,
  isProps,
  own,
  put,
  type Json,
  type Props,
} from './json.js';
import { blocksOf, type Block, type BlockNode } from './parse.js';
import { sourcesOf } from './sources.js';
import { adapterFor, handled, readFile, typedData } from './typed/index.js';
import { shellOf } from './typed/model.js';
import type { TypedFile } from './typed/types.js';
import {
  bindingOf,
  defaults,
  isKnown,
  placeholders,
  rootOf,
  fit,
} from './values.js';

/** The props a widget may change, each with the values it accepts. */
export type Editable = Record<string, Schema>;

const MAX_PROPS = 32;
const MAX_DEPTH = 8;
const TYPES: string[] = [
  'string',
  'number',
  'integer',
  'boolean',
  'array',
  'object',
  'null',
];
/** Notes for readers of a schema. They constrain nothing. */
const NOTES = ['title', 'default', 'examples', '$comment'];
const FIXED = ['of', 'id', 'class', '__proto__', 'constructor', 'prototype'];
const NAME = /^[\p{L}\p{N}_][\p{L}\p{N}_.:-]{0,63}$/u;

const usable = (k: string): boolean => NAME.test(k) && !FIXED.includes(k);

const fail = (why: string): never => {
  throw new DocError('invalid', why);
};

/** A copy of plain JSON data, or undefined for anything else. */
function copy(v: unknown, depth = 0): Json | undefined {
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v !== 'object' || depth > 32) return undefined;
  if (Array.isArray(v)) {
    const out: Json[] = [];
    for (const x of v) {
      const c = copy(x, depth + 1);
      if (c === undefined) return undefined;
      out.push(c);
    }
    return out;
  }
  const proto: unknown = Object.getPrototypeOf(v);
  if (proto !== null && Object.getPrototypeOf(proto) !== null) return undefined;
  const out: Props = {};
  for (const [k, x] of Object.entries(v)) {
    if (x === undefined) continue;
    const c = copy(x, depth + 1);
    if (c === undefined) return undefined;
    put(out, k, c);
  }
  return out;
}

const isType = (t: unknown): t is SchemaType =>
  typeof t === 'string' && TYPES.includes(t);

function readSchema(raw: unknown, depth: number): Schema | undefined {
  if (!isProps(raw) || depth > MAX_DEPTH) return undefined;
  const s: Schema = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (v === undefined || NOTES.includes(k)) continue;
    switch (k) {
      case 'type':
        if (isType(v)) s.type = v;
        else if (Array.isArray(v) && v.length && v.every(isType))
          s.type = [...v];
        else return undefined;
        break;
      case 'minimum':
      case 'maximum':
        if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
        s[k] = v;
        break;
      case 'description':
        if (typeof v !== 'string') return undefined;
        s.description = v;
        break;
      case 'enum': {
        const list = Array.isArray(v) ? copy(v) : undefined;
        if (!Array.isArray(list) || !list.length) return undefined;
        s.enum = list;
        break;
      }
      case 'properties': {
        if (!isProps(v)) return undefined;
        s.properties = {};
        for (const [name, sub] of Object.entries(v)) {
          const r = readSchema(sub, depth + 1);
          if (!r) return undefined;
          put(s.properties, name, r);
        }
        break;
      }
      case 'required':
        if (!Array.isArray(v) || !v.every((x) => typeof x === 'string'))
          return undefined;
        s.required = [...(v as string[])];
        break;
      case 'additionalProperties': {
        const r = typeof v === 'boolean' ? v : readSchema(v, depth + 1);
        if (r === undefined) return undefined;
        s.additionalProperties = r;
        break;
      }
      case 'items': {
        const r = readSchema(v, depth + 1);
        if (!r) return undefined;
        s.items = r;
        break;
      }
      case 'anyOf': {
        if (!Array.isArray(v) || !v.length) return undefined;
        const all = v.map((x) => readSchema(x, depth + 1));
        if (all.some((x) => !x)) return undefined;
        s.anyOf = all as Schema[];
        break;
      }
      default:
        // A rule this library can't enforce, or a `format` that names files
        // and variables, which widgets don't get to change.
        return undefined;
    }
  }
  return s;
}

/**
 * Checks what a widget declares as `editable`. Undefined when it declares
 * nothing or the declaration can't be used.
 */
export function readEditable(raw: unknown): Editable | undefined {
  if (!isProps(raw)) return undefined;
  const all = Object.entries(raw);
  if (!all.length || all.length > MAX_PROPS) return undefined;
  const out: Editable = {};
  for (const [k, v] of all) {
    const s = usable(k) ? readSchema(v, 0) : undefined;
    if (!s) return undefined;
    out[k] = s;
  }
  return out;
}

/** The checked values to write. */
function checked(b: Block, props: Props, editable: Editable): [string, Json][] {
  if (b.name !== 'Embed' && isCore(b.name))
    fail(`${b.name} has no props a widget can change`);
  if (!isProps(props)) fail('props must map names to values');
  return Object.entries(props).map(([k, raw]): [string, Json] => {
    if (!usable(k) || formatOf(defOf(b.name), k))
      fail(`${k} can't be changed by a widget`);
    const declared = isProps(editable) ? own(editable, k) : undefined;
    if (declared === undefined) fail(`${k} is not an editable prop`);
    const s = readSchema(declared, 0) ?? fail(`${k} has no usable schema`);
    const v = copy(raw);
    if (v === undefined) return fail(`${k} must be plain data`);
    const why = check(v, s, k)[0];
    if (why) fail(why);
    return [k, v];
  });
}

function limit(props: Props): void {
  const { of: _, ...rest } = props;
  if (JSON.stringify(rest).length > MAX_EMBED_PROPS)
    fail('These props are too large to save');
}

/** Writes a widget's value so that it reads back as itself. */
function literal(v: Json, values: Props, k: string): Json {
  if (typeof v === 'string') {
    if (v.startsWith('$$')) return `$${v}`;
    const path = bindingOf(v);
    if (path) return `$${v}`;
    const hit = placeholders(v).find((p) => isKnown(values, p.path));
    if (hit) fail(`${k} can't contain {{${hit.path}}}`);
    return v;
  }
  if (Array.isArray(v)) return v.map((x) => literal(x, values, k));
  if (!isProps(v)) return v;
  const out: Props = {};
  for (const [n, x] of Object.entries(v)) put(out, n, literal(x, values, k));
  return out;
}

function onBoard(
  source: string,
  target: string | BlockNode,
  props: Props,
  editable: Editable,
): string {
  const id = typeof target === 'string' ? target : target.id;
  const d = parseBoard(source);
  const e = id === undefined ? undefined : live(d).find((x) => x.id === id);
  if (!e)
    throw new DocError(
      'not-found',
      `Whiteboard: there is no element "${String(id)}"`,
    );
  const b = blockIn(e) ?? fail(`${String(id)} holds no block`);
  const next: Props = { ...b.props };
  for (const [k, v] of checked(b, props, editable)) put(next, k, v);
  if (equal(next, b.props)) return source;
  limit(next);
  e.customData = {
    ...e.customData,
    block: { ...e.customData.block, props: next },
  };
  bump(e, e);
  return writeBoard(d);
}

/**
 * Saves props a widget changed. A prop bound to a saved variable sets that
 * variable, and any other is rewritten on the block.
 */
export function updateProps(
  source: string,
  target: string | BlockNode,
  props: Props,
  editable: Editable,
  o?: AnswerOptions,
): string {
  const kind = kindFor(o);
  if (kind === 'whiteboard') return onBoard(source, target, props, editable);
  const typed = kind === 'data' ? typedData(o?.path, source) : undefined;
  if (typed) {
    const id = typeof target === 'string' ? target : (target.id ?? '');
    return route(typed, id, props, editable, { legacy: true }).source;
  }
  if (!isMarkdown(kind)) fail(`${o?.path} has no props to change`);
  const doc = openDoc(source);
  const id = typeof target === 'string' ? target : target.id;
  const node = blocksOf(doc.children).find((n) =>
    id !== undefined
      ? n.id === id
      : typeof target !== 'string' &&
        n.start === target.start &&
        n.name === target.name &&
        equal(own(n.props, 'of'), own(target.props, 'of')),
  );
  if (!node)
    throw new DocError('not-found', 'There is no such block in this document');
  if (node.broken) fail(`This ${node.name} block is broken`);

  const values = defaults(doc.state);
  const sources = sourcesOf(doc);
  for (const name of Object.keys(sources)) put(values, name, null);
  const bound: [string, Value | null][] = [];
  const direct: Props = {};
  for (const [k, v] of checked(node, props, editable)) {
    const path = bindingOf(own(node.props, k));
    if (path !== undefined && Object.hasOwn(sources, rootOf(path)))
      fail(`${k} comes from data.${rootOf(path)} and can't be changed here`);
    if (path !== undefined && own(doc.state, path)?.saved) {
      const clash = bound.find(([n]) => n === path);
      if (clash && !equal(clash[1], v))
        fail(`Two props set ${path} differently`);
      bound.push([path, v as Value | null]);
    } else put(direct, k, literal(v, values, k));
  }
  let out = source;
  if (Object.keys(direct).length) {
    limit({ ...node.props, ...direct });
    out = updateBlock(doc, node, { props: direct });
  }
  // Frontmatter comes last, so the block's offsets still hold above.
  return bound.length ? setValues(out, Object.fromEntries(bound)) : out;
}

export interface Routed {
  /** The file's source after the update. */
  source: string;
  /** Unsaved variables to change for this visit. */
  visit: Props;
  /** Props to hold on this placement for this visit, while presenting. */
  held: Props;
}

export interface RouteOptions {
  /** Keep every change for this visit only. */
  present?: boolean;
}

/**
 * Sends props a widget changed where their bindings lead: saved variables
 * and literals into the file, unsaved variables into `visit`.
 */
export function routeUpdate(
  file: TypedFile,
  id: string | BlockNode,
  props: Props,
  editable: Editable,
  o: RouteOptions = {},
): Routed {
  return route(file, id, props, editable, o);
}

function route(
  file: TypedFile,
  target: string | BlockNode,
  props: Props,
  editable: Editable,
  o: RouteOptions & { legacy?: boolean },
): Routed {
  if (file.type === 'whiteboard')
    return {
      source: onBoard(file.source, target, props, editable),
      visit: {},
      held: {},
    };
  if (file.readOnly && !o.present)
    throw new DocError('read-only', `${file.path} is read-only here`);
  const a = adapterFor(file);
  const node =
    file.doc && (typeof target !== 'string' || !handled(file.path, file.source))
      ? typeof target === 'string'
        ? blocksOf(file.doc.children).find((n) => n.id === target)
        : target
      : undefined;
  const id = typeof target === 'string' ? target : (target.id ?? '');
  const block =
    node ?? (id ? a.blocks(file).find((p) => p.id === id)?.block : undefined);
  if (!block)
    throw new DocError('not-found', 'There is no such block in this file');
  if (node?.broken) fail(`This ${node.name} block is broken`);

  const values = defaults(file.state);
  const sources = sourcesOf(shellOf(file));
  const derived = new Set(a.derives?.(file) ?? []);
  for (const name of [...Object.keys(sources), ...derived])
    put(values, name, null);
  const bound: Record<string, Value | null> = {};
  const visit: Props = {};
  const held: Props = {};
  const direct: Props = {};
  const refuse = (why: string): never => {
    throw new DocError(o.legacy ? 'invalid' : 'read-only', why);
  };
  for (const [k, v] of checked(block, props, editable)) {
    const path = bindingOf(own(block.props, k));
    const root = path === undefined ? undefined : rootOf(path);
    if (root !== undefined && Object.hasOwn(sources, root))
      refuse(`${k} comes from data.${root} and can't be changed here`);
    if (root !== undefined && derived.has(root))
      refuse(`${k} comes from ${root} and can't be changed here`);
    const variable = root === undefined ? undefined : own(file.state, root);
    if (o.present) {
      put(held, k, v);
      continue;
    }
    if (variable && path !== root && !o.legacy)
      refuse(`${k} reads part of ${root} and can't be changed here`);
    if (variable && path === root && (variable.saved || !o.legacy)) {
      const into = (variable.saved ? bound : visit) as Props;
      if (Object.hasOwn(into, root!) && !equal(into[root!], v))
        fail(`Two props set ${root} differently`);
      if (!variable.saved) {
        const f = fit(variable, v);
        if ('why' in f) fail(`${root} ${f.why}`);
      }
      put(into, root!, v);
    } else put(direct, k, literal(v, values, k));
  }
  let out = file.source;
  if (Object.keys(direct).length) {
    limit({ ...block.props, ...direct });
    out = node
      ? updateBlock(openDoc(file.doc!), node, { props: direct })
      : a.setProps(file, id, direct);
  }
  if (Object.keys(bound).length)
    out = setValues(out, bound, file.doc ? undefined : { path: file.path });
  return { source: out, visit, held };
}

/** The inputs among `names` that `routeUpdate` would accept now. */
export function writableOf(
  block: Pick<Block, 'props'>,
  names: string[],
  o: { state: Record<string, unknown>; fixed: Iterable<string>; can: boolean; present?: boolean },
): string[] {
  if (!o.can) return [];
  const fixed = new Set(o.fixed);
  return names.filter((k) => {
    const path = bindingOf(own(block.props, k));
    if (path === undefined) return true;
    const root = rootOf(path);
    if (fixed.has(root)) return false;
    return o.present || path === root || !Object.hasOwn(o.state, root);
  });
}

/** `routeUpdate` on source text. */
export function routeIn(
  path: string,
  source: string,
  id: string | BlockNode,
  props: Props,
  editable: Editable,
  o?: RouteOptions,
): Routed {
  const f =
    readFile(path, source) ?? fail(`${path} has no props to change`);
  return route(f, id, props, editable, o ?? {});
}
