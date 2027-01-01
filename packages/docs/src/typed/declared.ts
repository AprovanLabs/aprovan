// An adapter built from a declaration alone.
import { check, defOf, formatOf, tableOf, type Schema } from '../blocks.js';
import type { Conflict, Merged } from '../conflict.js';
import { select } from '../data/read.js';
import { setMeta, updateBlock } from '../edit.js';
import { nameOf } from '../files.js';
import { DocError, equal, isProps, own, put, type Json, type Props } from '../json.js';
import { refsOf, relink, type Ref } from '../links.js';
import { describe, strings } from '../outline.js';
import { blocksOf, toBlock, type Block } from '../parse.js';
import { plainTable, toPlain } from '../plain.js';
import { order } from '../review/data.js';
import { draft } from '../review/text.js';
import type { Draft, Plan } from '../review/types.js';
import { mapSources, refBinding } from '../sources.js';
import { toText } from '../values.js';
import { writeYaml } from '../yaml.js';
import {
  applyMeta,
  copy,
  fail,
  fresh,
  pointer,
  problem,
  rewrite,
  rootOfFile,
  setDocMeta,
  writable,
} from './model.js';
import { encodingOf, typedStem } from './names.js';
import type { Patch, Placement, TypeAdapter, TypeDef, TypedFile } from './types.js';

export const ITEM_ID = /^[A-Za-z_][\w-]{0,63}$/u;
export const MAX_PLACEMENTS = 200;
const MAX_PROPS = 8000;

type Step = string | number;

export function asBlock(v: Json | undefined): Block | undefined {
  if (!isProps(v)) return undefined;
  const name = own(v, 'name');
  const props = own(v, 'props') ?? {};
  if (typeof name !== 'string' || !/^[A-Za-z][\w-]*$/u.test(name) || !isProps(props))
    return undefined;
  const [id, label, body] = [own(v, 'id'), own(v, 'label'), own(v, 'body')];
  return {
    name,
    ...(typeof id === 'string' && id ? { id } : {}),
    ...(typeof label === 'string' ? { label } : {}),
    props,
    ...(typeof body === 'string' ? { body } : {}),
  };
}

const sub = (s: Schema | undefined, k: string): Schema | undefined =>
  (s?.properties && own(s.properties, k)) ??
  (typeof s?.additionalProperties === 'object' ? s.additionalProperties : undefined);

/** The alternative of `anyOf` that fits. */
function pick(s: Schema | undefined, v: Json): Schema | undefined {
  if (!s?.anyOf) return s;
  return s.anyOf.find((a) => !check(v, a).length) ?? s;
}

interface Item {
  id: string;
  item: Props;
  list: Json[];
  index: number;
  path: Step[];
  schema: Schema;
}
interface Found {
  items: Map<string, Item>;
  lists: Map<string, { list: Json[]; schema: Schema; make: () => Json[] }>;
  blocks: (Placement & { holder: Props | Json[]; key: Step })[];
  leaves: { holder: Props | Json[]; key: Step; value: string; format: 'ref' | 'markdown' }[];
  problems: string[];
}

const listName = (path: Step[]): string =>
  path.filter((p) => typeof p === 'string').join('.');

function scan(root: Props, schema: Schema): Found {
  const out: Found = { items: new Map(), lists: new Map(), blocks: [], leaves: [], problems: [] };
  const visit = (
    holder: Props | Json[],
    key: Step,
    given: Schema | undefined,
    path: Step[],
    at: string | undefined,
  ): void => {
    const v = (holder as Record<Step, Json>)[key]!;
    const s = pick(given, v);
    if (!s) return;
    if (s.format === 'block') {
      const b = asBlock(v);
      if (!b) return void out.problems.push(`${pointer(path)} is not a block`);
      out.blocks.push({ id: b.id ?? at ?? '', block: b, ...(at ? { at } : {}), holder, key });
      return;
    }
    if ((s.format === 'ref' || s.format === 'markdown') && typeof v === 'string') {
      if (v.trim()) out.leaves.push({ holder, key, value: v, format: s.format });
      return;
    }
    if (Array.isArray(v)) {
      const k = s.key;
      if (k) out.lists.set(listName(path), { list: v, schema: s, make: () => v });
      v.forEach((x, i) => {
        let here = at;
        if (k && isProps(x)) {
          const id = own(x, k);
          if (typeof id !== 'string' || !ITEM_ID.test(id))
            out.problems.push(`${pointer([...path, i])} needs a usable ${k}`);
          else if (out.items.has(id)) out.problems.push(`${id} is used twice`);
          else {
            here = id;
            out.items.set(id, { id, item: x, list: v, index: i, path: [...path, i], schema: s });
          }
        }
        visit(v, i, s.items, [...path, i], here);
      });
      return;
    }
    if (isProps(v))
      for (const k of Object.keys(s.properties ?? {})) {
        const c = s.properties![k]!;
        if (c.key && !Object.hasOwn(v, k) && !out.lists.has(listName([...path, k])))
          out.lists.set(listName([...path, k]), {
            list: [],
            schema: c,
            make: () => (v[k] = []) as Json[],
          });
      }
    if (isProps(v))
      for (const k of Object.keys(v)) visit(v, k, sub(s, k), [...path, k], at);
  };
  visit({ r: root }, 'r', schema, [], undefined);
  return out;
}

const titleOfItem = (i: Props, id: string): string => {
  for (const k of ['title', 'label', 'name']) {
    const v = own(i, k);
    if (typeof v === 'string' && v.trim()) return v.trim();
  }
  return id;
};

const setIn = (holder: Props | Json[], key: Step, v: Json): void => {
  if (Array.isArray(holder)) holder[key as number] = v;
  else put(holder, key as string, v);
};

const isFileImport = (v: string): boolean => /^(?:\.{1,2})?\//u.test(v);

/** Visits every reference in a data file's root, replacing in place. */
function mapRefs(
  root: Props,
  type: string,
  schema: Schema,
  to: (r: Ref) => string | undefined,
): boolean {
  let changed = false;
  const one = (ref: string, kind: Ref['kind'], more: Partial<Ref> = {}): string => {
    const next = to({ ref, kind, start: 0, end: 0, ...more });
    if (next === undefined || next === ref) return ref;
    changed = true;
    return next;
  };
  const links = own(root, 'links');
  if (typeof links === 'string') root['links'] = one(links, 'meta');
  else if (Array.isArray(links))
    root['links'] = links.map((l) => (typeof l === 'string' ? one(l, 'meta') : l));
  const imports = own(root, 'import');
  if (isProps(imports))
    for (const [k, v] of Object.entries(imports))
      if (typeof v === 'string' && isFileImport(v))
        put(imports, k, one(v, 'import', { key: k }));
  const data = mapSources(own(root, 'data'), (ref, key, glob) =>
    glob ? undefined : one(ref, 'data', { key }),
  );
  if (data.changed) root['data'] = data.value!;
  const content = own(root, type);
  if (!isProps(content)) return changed;
  const found = scan(content, schema);
  const md = (text: string): string =>
    relink(text, (r) => {
      const next = one(r.ref, r.kind, {
        ...(r.block ? { block: r.block } : {}),
        ...(r.key ? { key: r.key } : {}),
      });
      return next === r.ref ? undefined : next;
    });
  for (const l of found.leaves)
    setIn(l.holder, l.key, l.format === 'ref' ? one(l.value, 'prop', { key: String(l.key) }) : md(l.value));
  for (const b of found.blocks) {
    const raw = (b.holder as Record<Step, Json>)[b.key] as Props;
    const def = defOf(b.block.name);
    const props = own(raw, 'props');
    if (isProps(props))
      for (const [k, v] of Object.entries(props))
        if (formatOf(def, k) === 'ref' && typeof v === 'string' && v.trim() && !refBinding(v))
          put(props, k, one(v, b.block.name === 'Embed' ? 'embed' : 'prop', { block: b.block.name, key: k }));
    if (b.block.body) raw['body'] = md(b.block.body);
  }
  return changed;
}

// ---- Merging ----

const pack = (v: Json | undefined): string => (v === undefined ? '' : JSON.stringify(v, null, 2));

/** A conflict at a JSON Pointer, which `settle` can resolve. */
export const keyConflict = (
  path: Step[],
  base: Json | undefined,
  mine: Json | undefined,
  theirs: Json | undefined,
): Conflict => ({
  kind: 'key',
  key: pointer(path),
  start: 0,
  end: 0,
  base: pack(base),
  mine: pack(mine),
  theirs: pack(theirs),
});

export const mergedOf = (text: string, conflicts: Conflict[]): Merged => ({
  text,
  conflicts: conflicts.map((c) => ({ ...c, start: 0, end: text.length })),
});

function keyed(v: Json | undefined, k: string | undefined): Map<string, Props> | undefined {
  if (!k || !Array.isArray(v)) return undefined;
  const m = new Map<string, Props>();
  for (const x of v) {
    const id = isProps(x) ? own(x, k) : undefined;
    if (typeof id !== 'string' || m.has(id)) return undefined;
    m.set(id, x as Props);
  }
  return m;
}

function mergeValue(
  b: Json | undefined,
  m: Json | undefined,
  t: Json | undefined,
  s: Schema | undefined,
  path: Step[],
  out: Conflict[],
): Json | undefined {
  if (equal(m, t) || equal(b, t)) return m;
  if (equal(b, m)) return t;
  const clash = (): Json | undefined => {
    out.push(keyConflict(path, b, m, t));
    return m;
  };
  if (m !== undefined) s = pick(s, m);
  if (isProps(m) && isProps(t) && (b === undefined || isProps(b)) && path.length < 16) {
    const base = (b ?? {}) as Props;
    const res: Props = {};
    for (const k of order(order(Object.keys(m), Object.keys(t)), Object.keys(base))) {
      const v = mergeValue(own(base, k), own(m, k), own(t, k), sub(s, k), [...path, k], out);
      if (v !== undefined) put(res, k, v);
    }
    return res;
  }
  const [kb, km, kt] = [keyed(b ?? [], s?.key), keyed(m, s?.key), keyed(t, s?.key)];
  if (kb && km && kt) {
    const common = (x: Map<string, Props>): string =>
      [...x.keys()].filter((k) => kb.has(k) && km.has(k) && kt.has(k)).join('\n');
    const [ob, om, ot] = [common(kb), common(km), common(kt)];
    if (ob !== om && ob !== ot && om !== ot) return clash();
    const ids = ob !== ot ? order([...kt.keys()], [...km.keys()]) : order([...km.keys()], [...kt.keys()]);
    const res: Json[] = [];
    for (const id of ids) {
      const [x, y, z] = [kb.get(id), km.get(id), kt.get(id)];
      if (x && (!y || !z) && !equal(y ?? z, x)) return clash();
      const v = mergeValue(x, y, z, s?.items, [...path, res.length], out);
      if (v !== undefined) res.push(v);
    }
    return res;
  }
  return clash();
}

// ---- Comparing ----

interface Change {
  d: Draft;
  undo: (root: Props) => void;
}

const show = (v: Json | undefined): string =>
  v === undefined ? '' : typeof v === 'string' ? v : writeYaml(v).trimEnd();

function getIn(root: Json, path: Step[]): Json | undefined {
  let at: Json | undefined = root;
  for (const k of path) at = at && typeof at === 'object' ? (at as Record<Step, Json>)[k] : undefined;
  return at;
}

function compare(
  a: Json | undefined,
  b: Json | undefined,
  s: Schema | undefined,
  path: Step[],
  where: string,
  out: Change[],
): void {
  if (equal(a, b)) return;
  const kind = a === undefined ? 'add' : b === undefined ? 'del' : 'edit';
  const verb = kind === 'add' ? 'Added' : kind === 'del' ? 'Removed' : 'Changed';
  const whole = (name: string, at = pointer(path)): void => {
    out.push({
      d: draft({ verb, name, many: 'setting' }, { kind, scope: 'key', at, before: show(a), after: show(b) }),
      undo: (root) => {
        const parent = getIn(root, path.slice(0, -1)) as Props;
        const k = String(path.at(-1));
        if (a === undefined) delete parent[k];
        else put(parent, k, a);
      },
    });
  };
  if (b !== undefined) s = pick(s, b);
  if (isProps(a) && isProps(b) && s?.format !== 'block' && path.length < 12) {
    for (const k of order(Object.keys(b), Object.keys(a)))
      compare(own(a, k), own(b, k), sub(s, k), [...path, k], where, out);
    return;
  }
  const [ka, kb] = [keyed(a, s?.key), keyed(b, s?.key)];
  if (ka && kb) {
    const k = s!.key!;
    const find = (root: Props): [Json[], (id: string) => number] => {
      const list = getIn(root, path) as Json[];
      return [list, (id) => list.findIndex((x) => (x as Props)[k] === id)];
    };
    const kept = (m: Map<string, Props>): string[] => [...m.keys()].filter((i) => ka.has(i) && kb.has(i));
    for (const id of order([...kb.keys()], [...ka.keys()])) {
      const [x, y] = [ka.get(id), kb.get(id)];
      if (equal(x, y)) continue;
      const c = !x ? 'add' : !y ? 'del' : 'edit';
      out.push({
        d: draft(
          { verb: c === 'add' ? 'Added' : c === 'del' ? 'Removed' : 'Edited', name: titleOfItem((y ?? x)!, id), place: where, many: 'item' },
          { kind: c, scope: 'element', at: id, before: show(x), after: show(y) },
        ),
        undo: (root) => {
          const [list, idx] = find(root);
          const i = idx(id);
          if (!x) list.splice(i, 1);
          else if (i >= 0) list[i] = x;
          else list.splice(Math.min([...ka.keys()].indexOf(id), list.length), 0, x);
        },
      });
    }
    const [oa, ob] = [kept(ka), kept(kb)];
    if (oa.join('\n') !== ob.join('\n'))
      out.push({
        d: draft({ verb: 'Reordered', name: String(path.at(-1)), place: where }, { kind: 'move', scope: 'element', before: oa.join('\n'), after: ob.join('\n') }),
        undo: (root) => {
          const [list] = find(root);
          const rank = new Map(oa.map((id, i) => [id, i]));
          const id = (x: Json): string => (x as Props)[k] as string;
          const moved = list.filter((x) => rank.has(id(x))).sort((p, q) => rank.get(id(p))! - rank.get(id(q))!);
          let n = 0;
          list.forEach((x, i) => {
            if (rank.has(id(x))) list[i] = moved[n++]!;
          });
        },
      });
    return;
  }
  whole(String(path.at(-1)));
}

// ---- Plain output ----

const flat = (v: Json): Json => {
  const b = asBlock(v);
  if (b && isProps(v) && Object.hasOwn(v, 'props')) return b.body ?? b.label ?? b.name;
  return isProps(v) || (Array.isArray(v) && v.some((x) => x && typeof x === 'object'))
    ? JSON.stringify(v)
    : v;
};

export function plainValue(v: Json | undefined, depth = 0): string {
  if (v === undefined || v === null) return '';
  if (Array.isArray(v)) {
    if (!v.length) return '';
    if (v.every(Array.isArray)) return plainTable([], v as Json[][]);
    if (v.every(isProps)) {
      const cols = [...new Set(v.slice(0, 500).flatMap((r) => Object.keys(r as Props)))];
      const t = tableOf({ columns: cols, data: v.map((r) => Object.fromEntries(Object.entries(r as Props).map(([k, x]) => [k, flat(x)]))) });
      return plainTable(t.columns, t.rows);
    }
    return v.map((x) => `- ${toText(flat(x))}`).join('\n');
  }
  if (!isProps(v)) return toText(v);
  const simple = Object.entries(v).filter(([, x]) => x === null || typeof x !== 'object');
  const parts = simple.length
    ? [plainTable(['', ''], simple.map(([k, x]) => [k, x]))]
    : [];
  for (const [k, x] of Object.entries(v)) {
    if (x === null || typeof x !== 'object') continue;
    const inner = depth > 3 ? toText(flat(x)) : plainValue(x, depth + 1);
    if (inner) parts.push(`${'#'.repeat(Math.min(6, depth + 2))} ${k}\n\n${inner}`);
  }
  return parts.join('\n\n');
}

// ---- The adapter ----

const text = (v: Json | undefined): string => (typeof v === 'string' ? v.trim() : '');

/** Builds an adapter from a declaration. `over` replaces parts of it. */
export function declared(def: TypeDef, over: Partial<TypeAdapter> = {}): TypeAdapter {
  const { schema, name } = def;
  const md = def.encoding === 'md';

  const write = (f: TypedFile, root: Props): string => {
    if (over.write) return over.write(f, root);
    if (!md) return rewrite(f.source, f.encoding, root);
    const changes: Record<string, Json | undefined> = {};
    const was = f.doc!.meta;
    for (const k of new Set([...Object.keys(was), ...Object.keys(root)]))
      if (!equal(own(was, k), own(root, k))) changes[k] = own(root, k);
    return Object.keys(changes).length ? setMeta(f.doc!, changes) : f.source;
  };
  const edit = (f: TypedFile, fn: (c: Props, found: Found) => void): string => {
    writable(f);
    const c = copy(f.content);
    fn(c, scan(c, schema));
    return equal(c, f.content) ? f.source : write(f, { ...f.meta, [name]: c });
  };
  const exposed = (f: TypedFile): Props => {
    const out: Props = {};
    for (const [k, v] of Object.entries(f.content))
      if (k !== 'version' && (!def.exposes || def.exposes.includes(k))) put(out, k, v);
    return out;
  };

  const self: TypeAdapter = {
    def,
    describe(f) {
      const items = [...scan(f.content, schema).items.values()].map((i) => ({
        id: i.id,
        title: titleOfItem(i.item, i.id),
        depth: 2,
      }));
      if (f.doc) {
        const d = describe(f.doc);
        return { ...d, sections: [...d.sections, ...items] };
      }
      const id = text(own(f.meta, 'id'));
      return {
        ...(id ? { id } : {}),
        title: text(own(f.meta, 'title')),
        summary: text(own(f.meta, 'summary')).replace(/\s+/gu, ' ').slice(0, 200),
        tags: strings(own(f.meta, 'tags')),
        sections: items,
      };
    },
    validate(f) {
      const found = scan(f.content, schema);
      const out = [
        ...f.problems,
        ...check(f.content, schema, name).map((m) => problem('props', m)),
        ...found.problems.map((m) => problem('props', m)),
      ];
      if (found.blocks.length > MAX_PLACEMENTS)
        out.push(problem('props', `A file holds at most ${MAX_PLACEMENTS} blocks`));
      for (const b of found.blocks)
        if (JSON.stringify(b.block.props).length > MAX_PROPS)
          out.push(problem('props', `The props of ${b.id || b.block.name} are too large`));
      return out.slice(0, 100);
    },
    refs(f) {
      const out: Ref[] = f.doc ? refsOf(f.doc) : [];
      const root = f.doc ? { [name]: copy(f.content) } : copy(rootOfFile(f));
      mapRefs(root, name, schema, (r) => void out.push(r));
      return out;
    },
    relink(f, to) {
      if (f.readOnly) return f.source;
      if (f.doc) {
        const body = relink(f.doc, to);
        const root = { [name]: copy(f.content) };
        return mapRefs(root, name, schema, to) ? setMeta(body, root) : body;
      }
      const root = copy(rootOfFile(f));
      return mapRefs(root, name, schema, to) ? write(f, root) : f.source;
    },
    setMeta(f, changes) {
      if (Object.hasOwn(changes, name)) fail(`${name} holds the content`);
      if (f.doc) return setDocMeta(f, changes);
      writable(f);
      return write(f, { ...applyMeta(f.meta, changes), [name]: f.content });
    },
    blocks(f) {
      const own_: Placement[] = scan(f.content, schema).blocks.map(({ id, block, at }) => ({
        id,
        block,
        ...(at ? { at } : {}),
      }));
      return [...(f.doc ? docBlocks(f) : []), ...own_].slice(0, MAX_PLACEMENTS);
    },
    setProps(f, id, props) {
      if (f.doc && blocksOf(f.doc.children).some((b) => b.id === id)) {
        writable(f);
        return updateBlock(f.doc, id, { props });
      }
      return edit(f, (_c, found) => {
        const b = id ? found.blocks.find((x) => x.id === id) : undefined;
        if (!b) throw new DocError('not-found', `There is no block ${id}`);
        const raw = (b.holder as Record<Step, Json>)[b.key] as Props;
        raw['props'] = { ...b.block.props, ...props };
      });
    },
    patch(f, p: Patch) {
      if (!isProps(p)) fail('A patch is { set, remove }');
      const set = p.set ?? [];
      const remove = p.remove ?? [];
      if (!Array.isArray(set) || !Array.isArray(remove)) fail('set and remove are lists');
      return edit(f, (c) => {
        for (const id of remove) {
          const i = scan(c, schema).items.get(String(id));
          if (!i) throw new DocError('not-found', `There is no ${String(id)}`);
          i.list.splice(i.index, 1);
        }
        for (const e of set) {
          if (!isProps(e) || typeof e['id'] !== 'string' || !ITEM_ID.test(e['id']))
            fail('Each entry of set needs a usable id');
          const { id, in: into, ...fields } = e as { id: string } & Props;
          const found = scan(c, schema);
          const hit = found.items.get(id);
          if (hit) {
            for (const [k, v] of Object.entries(fields))
              if (v === null) delete hit.item[k];
              else put(hit.item, k, v);
            continue;
          }
          const names = [...found.lists.keys()];
          const target =
            typeof into === 'string' ? found.lists.get(into) : names.length === 1 ? found.lists.get(names[0]!) : undefined;
          if (!target)
            return fail(names.length ? `Say where ${id} goes with in: ${names.join(' or ')}` : `${def.label} has no items to add`);
          const item: Props = { [target.schema.key!]: id };
          for (const [k, v] of Object.entries(fields)) if (v !== null) put(item, k, v);
          target.make().push(item);
        }
        const why = check(c, schema, name)[0] ?? scan(c, schema).problems[0];
        if (why) fail(why);
      });
    },
    merge(b, m, t): Merged {
      const out: Conflict[] = [];
      const s: Schema = { type: 'object', properties: { [name]: schema } };
      const v = mergeValue(rootOfFile(b), rootOfFile(m), rootOfFile(t), s, [], out) as Props;
      return mergedOf(write(m, v), out);
    },
    diff(a, b): Plan {
      const out: Change[] = [];
      const [x, y] = [rootOfFile(a), rootOfFile(b)];
      const where = self.describe(b).title || nameOf(typedStem(b.path));
      for (const k of order(Object.keys(y), Object.keys(x)))
        if (k !== 'id') compare(own(x, k), own(y, k), k === name ? schema : undefined, [k], where, out);
      return {
        drafts: out.map((c) => c.d),
        undo: (chosen) => {
          const root = copy(y);
          for (const c of out) if (chosen.has(c.d)) c.undo(root);
          return write(b, root);
        },
      };
    },
    read(f, fragment, e) {
      if (e) return e.read(fragment);
      const v = exposed(f);
      if (!fragment) return v;
      if (fragment.startsWith('/')) return select(v, fragment);
      return scan(v, schema).items.get(fragment)?.item;
    },
    plain(f, fragment = '', e) {
      if (f.doc && !fragment) return toPlain(f.doc);
      const body = plainValue(self.read(f, fragment, e));
      const d = self.describe(f);
      const head = fragment ? '' : [`# ${d.title || nameOf(typedStem(f.path))}`, d.summary].filter(Boolean).join('\n\n');
      const all = [head, body].filter(Boolean).join('\n\n');
      return all ? `${all}\n` : '';
    },
    create(path, title) {
      const enc = encodingOf(path) ?? def.encoding;
      return fresh({ doc: 1, title, [name]: { version: def.version, ...copy(def.template ?? {}) } }, enc);
    },
    write,
  };
  Object.assign(self, over);
  return self;
}

export const docBlocks = (f: TypedFile): Placement[] =>
  blocksOf(f.doc!.children)
    .filter((b) => !b.broken && b.form !== 'inline')
    .map((b) => ({ id: b.id ?? '', block: toBlock(b) }));
