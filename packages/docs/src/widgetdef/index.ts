// What a widget declares about itself in `export const widget = {...}`.
// Hosts read it without running the widget.
import { check, coerce, isCore, type Schema, type SchemaType } from '../blocks.js';
import { readEditable, type Editable } from '../editable.js';
import { DocError, firstLine, isProps, own, plain, put, type Json, type Props } from '../json.js';
import type { Block } from '../parse.js';
import { revOf } from '../rev.js';
import type { Evaluation, Evaluator, Job, Placement } from '../typed/types.js';
import { bindingOf, isKnown, resolveValue, toNumber } from '../values.js';
import { exportsDefault, exportsName, literalExport } from './literal.js';

export { chartOf, type ChartData } from './chart.js';

export const WIDGET_API = 1;
export const MAX_TABLE = 10_000;
const MAX_INPUTS = 32;
const MAX_OUTPUTS = 16;
const MAX_EXAMPLES = 10;

/** Limits on one run of `compute`. */
export const COMPUTE_LIMITS = {
  ticks: 200,
  memoryBytes: 16 * 1024 * 1024,
  inputChars: 1024 * 1024,
  outputChars: 1024 * 1024,
  timeoutMs: 2000,
  jobs: 20,
};
export const COMPUTE_FAILED = "A widget's result couldn't be computed";

export type ColumnType = 'string' | 'number' | 'boolean';

/** One input or output. */
export interface Port extends Omit<Schema, 'type' | 'required' | 'format' | 'key'> {
  type?: SchemaType | SchemaType[] | 'table';
  /** Whether an input must be given. Inside `properties`, as in JSON Schema. */
  required?: boolean | string[];
  /** Whether a person may change this input through `block.update`. */
  editable?: boolean;
  /** Columns a table is expected to have. */
  columns?: Record<string, ColumnType>;
}

export interface WidgetSize {
  width: number;
  height: number;
  min?: [number, number];
}

export interface WidgetDef {
  api: number;
  title: string;
  description: string;
  inputs: Record<string, Port>;
  outputs: Record<string, Port>;
  size?: WidgetSize;
  uses: { tools: string[]; tasks: boolean };
  store: 'placement' | 'widget';
  fallback?: Block;
  examples: Props[];
}

const fail = (why: string): never => {
  throw new DocError('invalid', why);
};

const FIELDS = ['api', 'title', 'description', 'inputs', 'outputs', 'size', 'uses', 'store', 'fallback', 'examples'];
const TYPES = ['string', 'number', 'integer', 'boolean', 'array', 'object', 'null'];
const NAME = /^[A-Za-z_][\w-]{0,63}$/u;
const FIXED = ['of', 'id', 'class', '__proto__', 'constructor', 'prototype', '__widget', 'key', 'ref', 'children'];
/** Core blocks that can stand in for a widget. */
export const FALLBACK_BLOCKS = ['Table', 'Metrics', 'Bars', 'Chart', 'Callout'];

const map = (v: unknown, what: string): Props =>
  isProps(v) ? v : fail(`${what} must be an object`);
const text = (v: unknown, what: string, max: number): string =>
  v === undefined || v === null
    ? ''
    : typeof v === 'string' && v.length <= max
      ? v
      : fail(`${what} must be text of at most ${max} characters`);
const only = (o: Props, keys: string[], what: string): void => {
  const extra = Object.keys(o).find((k) => !keys.includes(k));
  if (extra !== undefined) fail(`${what} has no ${extra}. It takes ${keys.join(', ')}`);
};

function schema(raw: unknown, at: string, depth = 0): Schema {
  const o = map(raw, at);
  if (depth > 8) fail(`${at} is nested too deeply`);
  const s: Schema = {};
  for (const [k, v] of Object.entries(o)) {
    const here = `${at}.${k}`;
    switch (k) {
      case 'type':
        if (typeof v === 'string' && TYPES.includes(v)) s.type = v as SchemaType;
        else if (Array.isArray(v) && v.length && v.every((t) => TYPES.includes(t as string)))
          s.type = v as SchemaType[];
        else fail(`${here} must be one of ${[...TYPES, ...(depth ? [] : ['table'])].join(', ')}`);
        break;
      case 'description':
      case 'title':
        s[k] = text(v, here, 400);
        break;
      case 'default':
        s.default = v;
        break;
      case 'minimum':
      case 'maximum':
        if (typeof v !== 'number') fail(`${here} must be a number`);
        s[k] = v as number;
        break;
      case 'enum':
        if (!Array.isArray(v) || !v.length) fail(`${here} must be a list of values`);
        s.enum = v as Json[];
        break;
      case 'properties': {
        s.properties = {};
        for (const [n, sub] of Object.entries(map(v, here))) put(s.properties, n, schema(sub, `${here}.${n}`, depth + 1));
        break;
      }
      case 'required':
        if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) fail(`${here} must be a list of names`);
        s.required = v as string[];
        break;
      case 'additionalProperties':
        s.additionalProperties = typeof v === 'boolean' ? v : schema(v, here, depth + 1);
        break;
      case 'items':
        s.items = schema(v, here, depth + 1);
        break;
      case 'anyOf':
        if (!Array.isArray(v) || !v.length) fail(`${here} must be a list of schemas`);
        s.anyOf = (v as Json[]).map((x, i) => schema(x, `${here}[${i}]`, depth + 1));
        break;
      default:
        fail(`${at} has no ${k}`);
    }
  }
  return s;
}

function port(raw: unknown, at: string, input: boolean): Port {
  const { required, editable, columns, type, ...rest } = map(raw, at);
  const table = type === 'table';
  const inner: Props = { ...rest };
  if (type !== undefined && !table) inner['type'] = type;
  if (Array.isArray(required)) inner['required'] = required;
  else if (required !== undefined && (!input || typeof required !== 'boolean'))
    fail(`${at}.required must be ${input ? 'true or false' : 'a list of names'}`);
  const p: Port = schema(inner, at);
  if (required === true) p.required = true;
  if (editable !== undefined) {
    if (!input) fail(`${at} is an output and can't be editable`);
    if (typeof editable !== 'boolean') fail(`${at}.editable must be true or false`);
    if (editable) p.editable = true;
  }
  if (table) {
    p.type = 'table';
    if (p.items || p.properties || p.enum || p.anyOf) fail(`${at} is a table and takes only columns`);
  }
  if (columns !== undefined) {
    if (!table) fail(`${at}.columns belongs on type 'table'`);
    p.columns = {};
    for (const [c, t] of Object.entries(map(columns, `${at}.columns`))) {
      if (t !== 'string' && t !== 'number' && t !== 'boolean')
        fail(`${at}.columns.${c} must be string, number, or boolean`);
      put(p.columns, c, t as ColumnType);
    }
  }
  if (p.default !== undefined) {
    const r = fit(p.default, p, `${at}.default`);
    if ('why' in r) fail(r.why);
    p.default = (r as { value: Json }).value;
  }
  return p;
}

function ports(raw: unknown, what: string, max: number): Record<string, Port> {
  const all = Object.entries(map(raw ?? {}, what));
  if (all.length > max) fail(`A widget has at most ${max} ${what}`);
  const out: Record<string, Port> = {};
  for (const [k, v] of all) {
    if (!NAME.test(k) || FIXED.includes(k)) fail(`${k} can't name one of a widget's ${what}`);
    put(out, k, port(v, `${what}.${k}`, what === 'inputs'));
  }
  return out;
}

const pixels = (v: unknown, what: string): number =>
  typeof v === 'number' && v >= 40 && v <= 4000 ? Math.round(v) : fail(`${what} must be between 40 and 4000`);

/** Checks a widget definition. Throws a `DocError` saying what is wrong. */
export function readWidgetDef(raw: unknown): WidgetDef {
  let o: Props;
  try {
    o = map(plain(map(raw, 'widget')), 'widget');
  } catch (e) {
    return fail(firstLine(e));
  }
  only(o, FIELDS, 'widget');
  if ((own(o, 'api') ?? WIDGET_API) !== WIDGET_API) fail(`widget.api must be ${WIDGET_API}`);
  const inputs = ports(own(o, 'inputs'), 'inputs', MAX_INPUTS);
  const outputs = ports(own(o, 'outputs'), 'outputs', MAX_OUTPUTS);
  const both = Object.keys(outputs).find((k) => Object.hasOwn(inputs, k));
  if (both) fail(`${both} can't be both an input and an output`);
  for (const [k, p] of Object.entries(inputs))
    if (p.editable && !readEditable({ [k]: bare(schemaOf(p)) })) fail(`inputs.${k} can't be editable`);
  const def: WidgetDef = {
    api: WIDGET_API,
    title: text(own(o, 'title'), 'widget.title', 80),
    description: text(own(o, 'description'), 'widget.description', 400),
    inputs,
    outputs,
    uses: { tools: [], tasks: false },
    store: 'placement',
    examples: [],
  };
  const size = own(o, 'size');
  if (size !== undefined) {
    const s = map(size, 'widget.size');
    only(s, ['width', 'height', 'min'], 'widget.size');
    def.size = { width: pixels(s['width'], 'size.width'), height: pixels(s['height'], 'size.height') };
    const min = s['min'];
    if (min !== undefined) {
      if (!Array.isArray(min) || min.length !== 2) fail('size.min is [width, height]');
      def.size.min = (min as Json[]).map((n) => pixels(n, 'size.min')) as [number, number];
    }
  }
  const uses = own(o, 'uses');
  if (uses !== undefined) {
    const u = map(uses, 'widget.uses');
    only(u, ['tools', 'tasks'], 'widget.uses');
    const tools = u['tools'] ?? [];
    if (!Array.isArray(tools) || tools.length > 20 || !tools.every((t) => typeof t === 'string' && /^[\w./-]{1,200}$/u.test(t)))
      fail("widget.uses.tools is a list of tool paths, such as ['github.issues.list']");
    def.uses.tools = (tools as string[]).map((t) => t.replace(/^tools\./u, '').replaceAll('/', '.'));
    if (u['tasks'] !== undefined && typeof u['tasks'] !== 'boolean') fail('widget.uses.tasks must be true or false');
    def.uses.tasks = u['tasks'] === true;
  }
  const store = own(o, 'store') ?? 'placement';
  if (store !== 'placement' && store !== 'widget') fail("widget.store is 'placement' or 'widget'");
  def.store = store as WidgetDef['store'];
  const fb = own(o, 'fallback');
  if (fb !== undefined) {
    const f = map(fb, 'widget.fallback');
    only(f, ['name', 'props', 'label', 'body'], 'widget.fallback');
    const name = f['name'];
    if (typeof name !== 'string' || !FALLBACK_BLOCKS.includes(name) || !isCore(name))
      fail(`widget.fallback.name must be one of ${FALLBACK_BLOCKS.join(', ')}`);
    const label = text(f['label'], 'fallback.label', 200);
    const body = text(f['body'], 'fallback.body', 4000);
    def.fallback = {
      name: name as string,
      props: map(f['props'] ?? {}, 'fallback.props'),
      ...(label ? { label } : {}),
      ...(body ? { body } : {}),
    };
  }
  const ex = own(o, 'examples') ?? [];
  if (!Array.isArray(ex) || ex.length > MAX_EXAMPLES) fail(`widget.examples is a list of at most ${MAX_EXAMPLES}`);
  def.examples = (ex as Json[]).map((e, i) => {
    const r = prepareInputs(def, map(e, `examples[${i}]`));
    if (r.problems.length) fail(`examples[${i}]: ${r.problems[0]}`);
    return e as Props;
  });
  return def;
}

/** Whether a tool path is one the widget declared, or inside one. */
export const mayCall = (def: WidgetDef, path: string): boolean => {
  const p = path.replace(/^tools\./u, '').replaceAll('/', '.');
  return def.uses.tools.some((t) => p === t || p.startsWith(`${t}.`));
};

// ---- Values ----

const schemaOf = (p: Port): Schema => {
  const { required, editable: _e, columns, type, ...rest } = p;
  if (type === 'table')
    return {
      type: 'array',
      items: {
        type: 'object',
        ...(columns ? { properties: Object.fromEntries(Object.entries(columns).map(([c, t]) => [c, { type: [t, 'null'] as SchemaType[] }])) } : {}),
      },
    };
  return {
    ...rest,
    ...(type ? { type } : {}),
    ...(Array.isArray(required) ? { required } : {}),
  };
};

function cell(v: Json, t: ColumnType): Json | undefined {
  if (v === null || typeof v === t) return v;
  if (t === 'string') return String(v);
  if (t === 'number') return v === '' ? null : toNumber(v);
  return v === 'true' ? true : v === 'false' ? false : v === '' ? null : undefined;
}

function table(v: Json, p: Port, at: string, convert: boolean): { value: Json } | { why: string } {
  let rows = v;
  if (convert && typeof v === 'string' && v.trim().startsWith('[')) rows = coerce(v, { type: 'array' });
  if (!Array.isArray(rows)) return { why: `${at} must be a table, a list of records` };
  if (rows.length > MAX_TABLE) return { why: `${at} has more than ${MAX_TABLE} rows` };
  const cols = Object.entries(p.columns ?? {});
  const out: Json[] = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i]!;
    if (!isProps(r)) return { why: `${at}[${i}] must be a record` };
    let row = r;
    for (const [k, x] of Object.entries(r)) {
      if (x === null || typeof x !== 'object') continue;
      if (!convert || (p.columns && own(p.columns, k))) return { why: `${at}[${i}].${k} must be a single value` };
      // File records carry nested fields. Inputs keep what is flat.
      if (row === r) row = { ...r };
      if (Array.isArray(x) && x.every((y) => y === null || typeof y !== 'object')) put(row, k, x.join(', '));
      else delete row[k];
    }
    if (i === 0) {
      const missing = cols.find(([c]) => !(rows as Json[]).some((x) => isProps(x) && Object.hasOwn(x, c)));
      if (missing) return { why: `${at} needs a column ${missing[0]}` };
    }
    for (const [c, t] of cols) {
      const x = own(r, c);
      if (x === undefined || x === null || typeof x === t) continue;
      const y = convert ? cell(x, t) : undefined;
      if (y === undefined) return { why: `${at}[${i}].${c} must be a ${t}` };
      if (row === r) row = { ...r };
      put(row, c, y);
    }
    out.push(row);
  }
  return { value: out };
}

function fit(v: Json, p: Port, at: string, convert = true): { value: Json } | { why: string } {
  if (p.type === 'table') return table(v, p, at, convert);
  const s = schemaOf(p);
  const c = convert ? coerce(v, s) : v;
  const why = check(c, s, at)[0];
  return why ? { why } : { value: c };
}

export interface Prepared {
  inputs: Props;
  problems: string[];
}

/**
 * Converts a placement's props to the declared inputs and fills defaults.
 * Missing and null values take the default. Undeclared props are dropped.
 */
export function prepareInputs(def: WidgetDef, props: Props): Prepared {
  const inputs: Props = {};
  const problems: string[] = [];
  for (const [k, p] of Object.entries(def.inputs)) {
    const v = own(props, k);
    if (v === undefined || (v === null && !(Array.isArray(p.type) ? p.type.includes('null') : p.type === 'null'))) {
      if (p.default !== undefined) put(inputs, k, p.default);
      else if (p.required === true) problems.push(`${k} is required`);
      continue;
    }
    const r = fit(v, p, k);
    if ('why' in r) problems.push(r.why);
    else put(inputs, k, r.value);
  }
  return { inputs, problems };
}

/** The outputs `compute` returned, checked. Throws when they don't fit. */
export function checkOutputs(def: WidgetDef, value: unknown): Props {
  const o = map(value, 'What compute returns');
  const out: Props = {};
  for (const k of Object.keys(o)) if (!Object.hasOwn(def.outputs, k)) fail(`compute returned ${k}, which isn't a declared output`);
  for (const [k, p] of Object.entries(def.outputs)) {
    const v = own(o, k);
    if (v === undefined || v === null) {
      put(out, k, p.default ?? null);
      continue;
    }
    const r = fit(v, p, k, false);
    if ('why' in r) fail(r.why);
    put(out, k, (r as { value: Json }).value);
  }
  return out;
}

/** The editable inputs in the shape `block.update` checks. */
export function editableOf(def: WidgetDef): Editable | undefined {
  const out: Editable = {};
  for (const [k, p] of Object.entries(def.inputs))
    if (p.editable) put(out, k, bare(schemaOf(p)));
  return Object.keys(out).length ? out : undefined;
}

function bare(s: Schema): Schema {
  const { default: _d, title: _t, ...r } = s;
  if (r.properties) r.properties = Object.fromEntries(Object.entries(r.properties).map(([k, x]) => [k, bare(x)]));
  if (r.items) r.items = bare(r.items);
  if (r.anyOf) r.anyOf = r.anyOf.map(bare);
  if (typeof r.additionalProperties === 'object') r.additionalProperties = bare(r.additionalProperties);
  return r;
}

// ---- Fallbacks ----

/** What stands in for a widget: Markdown, or a core block. */
export type Fallback = { body: string } | { block: Block };

const isRows = (v: Json | undefined): v is Props[] => Array.isArray(v) && v.length > 0 && isProps(v[0]);
const isScalar = (v: Json | undefined): boolean => ['string', 'number', 'boolean'].includes(typeof v);

function unresolved(v: Json, values: Props): boolean {
  if (typeof v === 'string') {
    const p = bindingOf(v);
    return p !== undefined && (!isKnown(values, p) || resolveValue(v, values) === null);
  }
  if (Array.isArray(v)) return v.some((x) => unresolved(x, values));
  return isProps(v) && Object.values(v).some((x) => unresolved(x, values));
}

/**
 * What to show when a widget can't run: the block's body, the declared
 * fallback, a table or list made from its values, or its title.
 * `values` holds inputs and whatever outputs are known.
 */
export function fallbackOf(block: Pick<Block, 'body' | 'label'>, def: WidgetDef | undefined, values: Props): Fallback | undefined {
  if (block.body?.trim()) return { body: block.body };
  if (!def) return undefined;
  if (def.fallback && !unresolved(def.fallback.props, values)) {
    const f = def.fallback;
    const props = resolveValue(f.props, values) as Props;
    return { block: { ...f, props, ...(f.body ? { body: resolveValue(f.body, values) as string } : {}) } };
  }
  const outs = Object.keys(def.outputs);
  const figures = outs.filter((k) => isScalar(own(values, k)));
  const rows = outs.map((k) => own(values, k)).find(isRows);
  if (rows) return { block: { name: 'Table', props: { data: rows } } };
  if (figures.length)
    return {
      block: {
        name: 'Metrics',
        props: { items: figures.map((k) => ({ label: def.outputs[k]!.title || k, value: values[k]! })) },
      },
    };
  const given = Object.entries(def.inputs)
    .filter(([, p]) => p.type === 'table')
    .map(([k]) => own(values, k))
    .find(isRows);
  if (given) return { block: { name: 'Table', props: { data: given } } };
  const title = def.title || block.label || '';
  if (!title && !def.description) return undefined;
  return {
    block: {
      name: 'Callout',
      props: title ? { title } : {},
      ...(def.description ? { body: def.description } : {}),
    },
  };
}

// ---- Reading source ----

export interface WidgetSource {
  def?: WidgetDef;
  /** Editable inputs, from `widget` or the older `editable`. */
  editable?: Editable;
  /** Whether it exports `compute`. */
  computes: boolean;
  /** Whether it has a view. */
  view: boolean;
  /** Why its definition can't be used. */
  problem?: string;
}

const seen = new Map<string, WidgetSource>();

/** Reads what a widget's source declares, without running it. */
export function widgetOf(source: string): WidgetSource {
  const hit = seen.get(source);
  if (hit) return hit;
  const out: WidgetSource = { computes: false, view: true };
  try {
    const raw = literalExport(source, 'widget');
    if (raw !== undefined) {
      if (exportsName(source, 'editable')) fail('Declare editable inputs in widget.inputs, without a separate editable');
      out.def = readWidgetDef(raw);
      const e = editableOf(out.def);
      if (e) out.editable = e;
      out.computes = exportsName(source, 'compute');
      out.view = exportsDefault(source);
      if (out.computes && !Object.keys(out.def.outputs).length) fail('compute needs outputs declared in widget.outputs');
      if (!out.computes && Object.keys(out.def.outputs).length) fail('widget.outputs needs export function compute(inputs)');
    } else if (source.includes('editable')) {
      const e = readEditable(literalExport(source, 'editable'));
      if (e) out.editable = e;
    }
  } catch (e) {
    delete out.def;
    delete out.editable;
    out.computes = false;
    out.problem = firstLine(e);
  }
  if (seen.size > 200) seen.delete(seen.keys().next().value!);
  seen.set(source, out);
  return out;
}

/** Whether a widget's source computes outputs for `data`. */
export function computes(source: string, _placement?: Placement): boolean {
  return source.includes('compute') && widgetOf(source).computes;
}

/**
 * An evaluator for widget jobs. `run` calls the widget's `compute` in a
 * sandbox. `detail` receives the reason for a failure, which may hold text
 * the widget chose; the evaluation itself carries only a generic problem.
 */
export function widgetEvaluator(
  run: (job: Job, inputs: Props) => Promise<unknown>,
  detail?: (job: Job, why: string) => void,
): Evaluator {
  return async (job) => {
    const failed = (why: string, shown = COMPUTE_FAILED): Evaluation => {
      detail?.(job, why.slice(0, 200));
      return { values: {}, read: () => null, problems: [shown] };
    };
    const { def } = widgetOf(job.source);
    if (!def) return failed('This widget has no usable definition');
    const { inputs, problems } = prepareInputs(def, job.inputs);
    if (problems.length) return failed(problems[0]!, `${def.title || job.widget || 'A widget'}: ${problems[0]}`);
    if (JSON.stringify(inputs).length > COMPUTE_LIMITS.inputChars) return failed('The inputs are too large to compute');
    try {
      const values = checkOutputs(def, await run(job, inputs));
      return { values, read: () => values, problems: [] };
    } catch (e) {
      return failed(firstLine(e));
    }
  };
}

/** Where a placement's outputs are kept. Placements without an id go by content. */
export const outputKey = (id: string | undefined, b: Pick<Block, 'name' | 'props'>): string =>
  id || `@${revOf(JSON.stringify([b.name, b.props]))}`;

/**
 * A classic script for a defined widget's Patchwork frame, run after the
 * host's `widget` kit. It takes the context out of `__widget`, adds
 * `useWidget` to the kit, and gives `block.update` errors a `code`.
 */
export const WIDGET_RUNTIME = `(() => {
const rt = window.__patchwork;
const R = rt.modules.react;
const kit = rt.modules.widget || (rt.modules.widget = { __esModule: true });
const services = typeof window.tools === 'object' && window.tools ? window.tools : {};
let connected = Object.prototype.hasOwnProperty.call(services, 'tools');
const Ctx = R.createContext({ layout: 'flow', width: window.innerWidth, mode: 'view', writable: [], theme: {} });
const err = (code, message) => Object.assign(new Error(message), { code });
let line = Promise.resolve();
const update = (change) => {
  const props = JSON.parse(JSON.stringify((change && change.props) || {}));
  const out = line.then(async () => {
    const denied = () => err('denied', "Widgets with access to connections can't save their inputs");
    if (connected) throw denied();
    if (JSON.stringify(props).length > 12000) throw err('too-large', 'These props are too large to save');
    let r;
    try {
      r = await (rt.call || held.call)('block', 'update', { props, coded: true });
    } catch (e) {
      const m = String((e && e.message) || e);
      if (/not declared in this widget/.test(m)) throw err('unavailable', 'Mark the inputs to save editable: true in widget.inputs');
      throw err('unavailable', m);
    }
    if (r && r.error) throw err(r.error.code, r.error.message);
    return r;
  });
  line = out.catch(() => undefined);
  return out;
};
const call = kit.call || ((n, o, a) => (rt.call || held.call)(n, o, a));
const held = window.__patchworkDefine;
rt.modules.widget = Object.assign({}, kit, {
  useWidget: () => R.useContext(Ctx),
  block: { update },
  call: (n, o, a) => (n === 'block' && o === 'update' ? update(a) : call(n, o, a)),
});
const theme = (c) => {
  const s = document.documentElement.style;
  for (const [k, v] of Object.entries(c.theme || {})) s.setProperty('--widget-' + k.replace(/[A-Z]/g, (m) => '-' + m.toLowerCase()), String(v));
  const t = c.theme || {};
  if (t.scheme === 'dark' || s.color) {
    s.color = t.text || '';
    document.body.style.color = t.text || '';
    s.colorScheme = t.scheme === 'dark' ? 'dark' : '';
  }
  document.documentElement.dataset.layout = c.layout || 'flow';
  document.documentElement.dataset.mode = c.mode || 'view';
};
const define = held.define;
held.define = (f) => define.call(held, function (require, module, exports, React) {
  f(require, module, exports, React);
  const out = module.exports || {};
  const C = out.__esModule ? out.default : out;
  const plain = (typeof C === 'function' && C.constructor.name !== 'AsyncFunction') || (C && C.$$typeof);
  if (!plain) return;
  const Wrap = (all) => {
    const { __widget, ...props } = all || {};
    const key = JSON.stringify(__widget || null);
    if (__widget && __widget.connected) connected = true;
    const ctx = R.useMemo(() => {
      if (!__widget) return { layout: 'flow', width: window.innerWidth, mode: 'view', writable: [], theme: {} };
      const { connected: _, ...c } = __widget;
      return c;
    }, [key]);
    R.useLayoutEffect(() => theme(ctx), [ctx]);
    return R.createElement(Ctx.Provider, { value: ctx }, R.createElement(C, props));
  };
  module.exports = Object.assign({}, out.__esModule ? out : {}, { __esModule: true, default: Wrap });
});
})();`;
