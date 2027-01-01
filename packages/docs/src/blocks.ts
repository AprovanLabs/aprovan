// What each block accepts. Core blocks and a host's own blocks share one
// definition shape.
import {
  equal,
  isProps,
  own,
  put,
  readJson,
  type Json,
  type Props,
} from './json.js';
import type { Block, Form } from './parse.js';
import { EXTRA_BLOCKS } from './typed/extra.js';
import { boundRef, isFileRecord, refBinding } from './sources.js';
import {
  bindingOf,
  FORMATS,
  isKnown,
  lookup,
  namedBy,
  resolveValue,
  toList,
  toNumber,
  toText,
  type VariableType,
} from './values.js';

export type SchemaType =
  | 'string'
  | 'number'
  | 'integer'
  | 'boolean'
  | 'array'
  | 'object'
  | 'null';

/** The subset of JSON Schema that describes props. */
export interface Schema {
  type?: SchemaType | SchemaType[];
  description?: string;
  enum?: Json[];
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
  anyOf?: Schema[];
  /**
   * `ref`: a reference to a file. `variable`: the name of a variable.
   * Neither is replaced by a variable's value.
   * `block`: holds a Block. `markdown`: prose whose links are followed.
   */
  format?: 'ref' | 'variable' | 'block' | 'markdown';
  /** On a list of objects, the field holding each item's id. */
  key?: string;
  title?: string;
  default?: Json;
  minimum?: number;
  maximum?: number;
}

export interface BlockDef {
  description?: string;
  /**
   * What the Markdown inside a container is: `content` the block shows,
   * `fallback` shown when the block can't be, or `none`. Defaults to
   * `fallback`.
   */
  body?: 'content' | 'fallback' | 'none';
  /** The forms the block may take. Defaults to `leaf` and `container`. */
  forms?: Form[];
  props?: Schema;
}

export type BlockDefs = Record<string, BlockDef>;

const text: Schema = { type: 'string' };
const scalar: Schema = { type: ['string', 'number', 'boolean'] };
const number: Schema = { type: 'number' };
const list: Schema = { type: 'array' };
const variable: Schema = { type: 'string', format: 'variable' };
const object = (
  properties: Record<string, Schema>,
  required: string[] = [],
): Schema => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
});
const entries = (value: Schema): Schema => ({
  type: 'array',
  items: {
    type: 'object',
    properties: { label: scalar, value, note: scalar },
    required: ['value'],
  },
});
const fields = { label: text, value: text, note: text };
const control = (
  description: string,
  more: Record<string, Schema> = {},
): BlockDef => ({
  description,
  body: 'none',
  forms: ['leaf', 'container'],
  props: object({ bind: variable, label: text, ...more }, ['bind']),
});

export const CORE_BLOCKS: Readonly<BlockDefs> = {
  Embed: {
    description: 'Shows another file. Other props are inputs to a widget.',
    body: 'fallback',
    props: {
      type: 'object',
      properties: { of: { type: 'string', format: 'ref' } },
      required: ['of'],
    },
  },
  Callout: {
    description: 'Sets content apart.',
    body: 'content',
    props: object({
      title: text,
      badge: text,
      tone: { enum: ['info', 'good', 'warn', 'bad'] },
    }),
  },
  Metrics: {
    description: 'A row of labeled figures.',
    body: 'fallback',
    props: object({ items: entries(scalar), ...fields }, ['items']),
  },
  Bars: {
    description: 'Horizontal bars scaled to the largest value.',
    body: 'fallback',
    props: object({ items: entries(number), ...fields, unit: text }, ['items']),
  },
  Table: {
    description: 'A table from `data` records or from `columns` and `rows`.',
    body: 'fallback',
    props: object({
      columns: { type: 'array', items: text },
      rows: { type: 'array', items: list },
      data: { type: 'array', items: { type: 'object' } },
    }),
  },
  When: {
    description: 'Shows its content when a value is true or equals `is`.',
    body: 'content',
    forms: ['container'],
    props: object({ value: {}, bind: variable, is: scalar }),
  },
  Each: {
    description: 'Repeats its content for each item, available as `item`.',
    body: 'content',
    forms: ['container'],
    props: object({ items: list }, ['items']),
  },
  Choice: control('Picks one of several values, or several for a list.', {
    options: { type: 'array', items: text },
  }),
  Option: {
    description: 'Picks one value of a variable.',
    body: 'none',
    forms: ['leaf'],
    props: object({ bind: variable, value: scalar, label: text }, [
      'bind',
      'value',
    ]),
  },
  Toggle: control('Turns a boolean on or off.'),
  Slider: control('Picks a number in a range.', {
    min: number,
    max: number,
    step: number,
  }),
  Input: control('Takes typed text or a number.', {
    placeholder: text,
    multiline: { type: 'boolean' },
  }),
  var: {
    description: 'Shows the value of a variable.',
    body: 'none',
    forms: ['inline', 'leaf'],
    props: object({ name: variable, format: { enum: FORMATS } }, ['name']),
  },
  notes: {
    description: 'Speaker notes, hidden from readers.',
    body: 'content',
    forms: ['container'],
    props: object({}),
  },
  ...EXTRA_BLOCKS,
};

/** The controls that change a variable, and the types each accepts. */
export const CONTROLS: Record<string, VariableType[]> = {
  Choice: ['enum', 'list'],
  Option: ['enum', 'list', 'string', 'number', 'boolean'],
  Toggle: ['boolean'],
  Slider: ['number'],
  Input: ['string', 'number'],
};

export const isCore = (name: string): boolean =>
  Object.hasOwn(CORE_BLOCKS, name);

/** The definition of a block. Core names can't be replaced. */
export const defOf = (
  name: string,
  extra: BlockDefs = {},
): BlockDef | undefined => own(CORE_BLOCKS, name) ?? own(extra, name);

// ---- Schemas ----

const typeOf = (v: Json): SchemaType =>
  v === null ? 'null' : Array.isArray(v) ? 'array' : (typeof v as SchemaType);

const types = (s: Schema): SchemaType[] =>
  s.type === undefined ? [] : Array.isArray(s.type) ? s.type : [s.type];

const fits = (v: Json, t: SchemaType): boolean =>
  t === 'integer' ? Number.isInteger(v) : typeOf(v) === t;

/** Converts text from an attribute to the type a schema asks for. */
export function coerce(v: Json, s: Schema): Json {
  if (s.anyOf) {
    for (const alt of s.anyOf) {
      const c = coerce(v, alt);
      if (!check(c, alt).length) return c;
    }
    return v;
  }
  const want = types(s);
  let out = v;
  if (typeof v === 'string' && want.length && !want.includes('string')) {
    for (const t of want) {
      if (t === 'number' || t === 'integer') {
        const n = toNumber(v);
        if (n !== undefined) {
          out = n;
          break;
        }
      } else if (
        t === 'boolean' &&
        (v === '' || v === 'true' || v === 'false')
      ) {
        out = v !== 'false';
        break;
      } else if (t === 'array') {
        out = toList(v);
        break;
      } else if (t === 'object') {
        try {
          const o = readJson(v);
          if (isProps(o)) {
            out = o;
            break;
          }
        } catch {
          // Left as text for `check` to report.
        }
      }
    }
  } else if (
    (typeof v === 'number' || typeof v === 'boolean') &&
    want.includes('string') &&
    !want.some((t) => fits(v, t))
  )
    out = String(v);
  if (Array.isArray(out) && s.items) return out.map((x) => coerce(x, s.items!));
  if (isProps(out) && (s.properties || isProps(s.additionalProperties))) {
    const copy: Props = {};
    for (const [k, x] of Object.entries(out)) {
      const sub = subSchema(s, k);
      put(copy, k, sub ? coerce(x, sub) : x);
    }
    return copy;
  }
  return out;
}

function subSchema(s: Schema, key: string): Schema | undefined {
  const known = s.properties && own(s.properties, key);
  if (known) return known;
  return typeof s.additionalProperties === 'object'
    ? s.additionalProperties
    : undefined;
}

/** What is wrong with a value, as messages. */
export function check(v: Json, s: Schema, at = ''): string[] {
  const name = at || 'props';
  if (s.anyOf && !s.anyOf.some((alt) => !check(v, alt, at).length))
    return [`${name} has the wrong shape`];
  const want = types(s);
  if (want.length && !want.some((t) => fits(v, t)))
    return [`${name} must be ${want.join(' or ')}`];
  if (s.enum && !s.enum.some((e) => equal(e, v)))
    return [`${name} must be one of ${s.enum.map(toText).join(', ')}`];
  if (typeof v === 'number') {
    if (s.minimum !== undefined && v < s.minimum)
      return [`${name} must be at least ${s.minimum}`];
    if (s.maximum !== undefined && v > s.maximum)
      return [`${name} must be at most ${s.maximum}`];
  }
  const out: string[] = [];
  if (Array.isArray(v) && s.items)
    v.forEach((x, i) => out.push(...check(x, s.items!, `${at}[${i}]`)));
  if (isProps(v)) {
    const path = (k: string): string => (at ? `${at}.${k}` : k);
    for (const k of s.required ?? [])
      if (!Object.hasOwn(v, k)) out.push(`${path(k)} is required`);
    for (const [k, x] of Object.entries(v)) {
      const sub = subSchema(s, k);
      if (sub) out.push(...check(x, sub, path(k)));
      else if (s.additionalProperties === false)
        out.push(`${path(k)} is not a known prop`);
    }
  }
  return out;
}

export const formatOf = (
  def: BlockDef | undefined,
  key: string,
): Schema['format'] =>
  def?.props?.properties ? own(def.props.properties, key)?.format : undefined;

/**
 * A block's props with variables filled in and types converted. `refs` are
 * the files queries returned, which `$item.ref` may name.
 */
export function propsOf(
  b: Block,
  values: Props,
  extra?: BlockDefs,
  refs?: Iterable<string>,
): Props {
  const def = defOf(b.name, extra);
  const out: Props = {};
  for (const [k, v] of Object.entries(b.props)) {
    const f = formatOf(def, k);
    if (f === 'ref' && refs && refBinding(v))
      put(out, k, boundRef(v, values, refs) ?? '');
    else put(out, k, f === 'ref' || f === 'variable' ? v : resolveValue(v, values));
  }
  return def?.props ? (coerce(out, def.props) as Props) : out;
}

/** True when a prop reads a variable anywhere inside. */
export function readsVariable(v: Json, values?: Props): boolean {
  if (typeof v === 'string') {
    const p = bindingOf(v);
    return p !== undefined && (!values || isKnown(values, p));
  }
  if (Array.isArray(v)) return v.some((x) => readsVariable(x, values));
  return isProps(v) && Object.values(v).some((x) => readsVariable(x, values));
}

// ---- Meaning shared by every reader ----

export const MAX_EACH = 500;
export const MAX_ROWS = 500;

/** Whether a `When` shows its content. */
export function isShown(b: Block, values: Props): boolean {
  const bind = own(b.props, 'bind');
  const value =
    bind !== undefined
      ? lookup(values, namedBy(bind) ?? '')
      : resolveValue(own(b.props, 'value') ?? null, values);
  const is = own(b.props, 'is');
  return holds(value, is === undefined ? undefined : resolveValue(is, values));
}

/** The rule of `When`: truthy without `is`, else equal or, in a list, held. */
export function holds(value: Json | undefined, is: Json | undefined): boolean {
  if (Array.isArray(value)) {
    if (is === undefined) return value.length > 0;
    const want = toText(is);
    return value.some((x) => toText(x) === want);
  }
  if (is === undefined) return Boolean(value) && value !== 'false';
  const want = toText(is);
  // An unset variable counts as off.
  return value === undefined || value === null
    ? want === 'false' || want === ''
    : toText(value) === want;
}

/** The items an `Each` repeats over. */
export const eachItems = (b: Block, values: Props): Json[] =>
  toList(resolveValue(own(b.props, 'items') ?? [], values)).slice(0, MAX_EACH);

const fieldOf = (r: Props, k: string): Json | undefined =>
  own(r, k) ?? lookup(r, k);

/** The figures `Metrics` or `Bars` shows. */
export function figuresOf(p: Props): Props[] {
  const names = ['label', 'value', 'note']
    .map((k) => [k, toText(own(p, k))] as const)
    .filter(([, f]) => f);
  return toList(own(p, 'items'))
    .slice(0, MAX_ROWS)
    .map((x) => {
      const r = isProps(x) ? x : { value: x };
      if (!names.length) return r;
      const out: Props = {};
      for (const k of ['label', 'value', 'note']) {
        const v = own(r, k);
        if (v !== undefined) out[k] = v;
      }
      for (const [k, f] of names) out[k] = fieldOf(r, f) ?? null;
      return out;
    });
}

/** The columns a table of file records shows unasked. */
function fileColumns(records: Props[]): string[] {
  const has = (k: string): boolean =>
    records.some((r) => {
      const v = own(r, k);
      return Array.isArray(v) ? v.length > 0 : Boolean(v);
    });
  return ['title', ...['summary', 'tags'].filter(has)];
}

/** The columns and rows a `Table` shows. */
export function tableOf(p: Props): { columns: string[]; rows: Json[][] } {
  const given = toList(own(p, 'columns')).map(toText);
  const data = own(p, 'data');
  if (data !== undefined && data !== null) {
    const records = toList(data)
      .slice(0, MAX_ROWS)
      .map((d) => (isProps(d) ? d : { value: d }));
    const columns = given.length
      ? given
      : isFileRecord(records[0])
        ? fileColumns(records)
        : Object.keys(records[0] ?? {});
    return {
      columns,
      rows: records.map((r) => columns.map((c) => fieldOf(r, c) ?? null)),
    };
  }
  return {
    columns: given,
    rows: toList(own(p, 'rows')).slice(0, MAX_ROWS).map(toList),
  };
}
