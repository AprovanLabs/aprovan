// What an extension declares. Hosts read it without running any code.
import { isMarkdown, kindOf, normalizePath } from '../files.js';
import {
  DocError,
  firstLine,
  isProps,
  own,
  put,
  readJson,
  type Json,
  type Props,
} from '../json.js';
import { sha256Of } from '../rev.js';
import { isGlob, isSource, type Query } from '../sources.js';
import { isVariableName } from '../values.js';

export const EXTENSION_API = 1;
export const EXTENSION_SUFFIX = '.extension.json';
export const MAX_EXTENSION = 1024 * 1024;

/** File types an extension may hand to the person. */
export const EXPORT_TYPES: Record<string, string> = {
  'application/epub+zip': '.epub',
  'application/zip': '.zip',
  'application/pdf': '.pdf',
  'application/json': '.json',
  'text/markdown': '.md',
  'text/plain': '.txt',
  'text/csv': '.csv',
  'image/png': '.png',
  'image/jpeg': '.jpg',
};

export interface ViewDef {
  id: string;
  /** Shown on the tab for this view. */
  label: string;
  /** Frontmatter keys a document must have. */
  requires: string[];
  /** Queries relative to the shown document, kept inside its folder. */
  reads: Record<string, Query>;
}

export interface ExportDef {
  id: string;
  label: string;
  type: string;
}

/** Files that start something new. `{{title}}` is filled in. */
export interface TemplateDef {
  id: string;
  label: string;
  description?: string;
  /** The file to open, one of `files`. */
  open: string;
  files: Record<string, string>;
}

export interface ExtensionManifest {
  api: number;
  name: string;
  title: string;
  version: string;
  description: string;
  views: ViewDef[];
  /** Frontmatter keys a view may change in the document it shows. */
  writes: string[];
  /** Frontmatter paths, such as `book.cover`, that name images to show. */
  images: string[];
  /** Whether a view may add documents inside the folders it reads. */
  creates: boolean;
  exports: ExportDef[];
  templates: TemplateDef[];
}

export interface Extension {
  manifest: ExtensionManifest;
  /** A CommonJS module whose default export is a React component. */
  code: string;
  css: string;
  /** SHA-256 of the whole bundle. */
  hash: string;
}

const fail = (why: string): never => {
  throw new DocError('invalid', `Extension: ${why}`);
};

const RESERVED = ['doc', 'id', 'state', 'import', 'links'];

function text(o: Props, k: string, max: number, fallback?: string): string {
  const v = own(o, k) ?? fallback;
  if (
    typeof v !== 'string' ||
    v.length > max ||
    (!v.trim() && fallback === undefined)
  )
    return fail(`${k} must be text of at most ${max} characters`);
  return v;
}
function id(o: Props, k: string): string {
  const v = text(o, k, 40);
  return /^[a-z][a-z0-9-]*$/u.test(v)
    ? v
    : fail(`${k} must be lowercase letters, digits, and dashes`);
}
function list(o: Props, k: string, max: number): Json[] {
  const v = own(o, k) ?? [];
  return Array.isArray(v) && v.length <= max
    ? v
    : fail(`${k} must be a list of at most ${max}`);
}
const map = (v: Json | undefined, what: string): Props =>
  isProps(v) ? v : fail(`${what} must be an object`);
const strings = (o: Props, k: string, max: number, ok: RegExp): string[] =>
  list(o, k, max).map((s) =>
    typeof s === 'string' && ok.test(s)
      ? s
      : fail(`${k} holds an unusable name`),
  );
const KEY = /^[A-Za-z_][\w-]{0,63}$/u;

/** Whether a path stays inside the folder it is written from. */
export function staysInside(ref: string): boolean {
  let p = ref.trim();
  try {
    p = decodeURIComponent(p);
  } catch {
    return false;
  }
  return (
    Boolean(p) &&
    !/^[/\\]|^[a-z][\w+.-]*:/iu.test(p) &&
    !p.includes('\\') &&
    !p.split(/[/,{}]/u).includes('..')
  );
}

/** Why a query would reach outside its folder, or undefined. */
export function outside(q: Json | undefined): string | undefined {
  if (typeof q === 'string')
    return staysInside(q) ? undefined : `${q} is outside this folder`;
  if (!isProps(q)) return 'not a query';
  const from = own(q, 'from');
  if (typeof from === 'string' && !from.startsWith('$') && !staysInside(from))
    return `${from} is outside this folder`;
  for (const k of ['files', 'exclude', 'order']) {
    const v = own(q, k);
    for (const s of Array.isArray(v) ? v : v === undefined ? [] : [v])
      if (typeof s !== 'string' || !staysInside(s))
        return `${String(s)} is outside this folder`;
  }
  return undefined;
}

function view(raw: Json): ViewDef {
  const o = map(raw, 'A view');
  const requires = strings(o, 'requires', 5, KEY);
  if (!requires.length) fail('A view requires at least one frontmatter key');
  const reads: Record<string, Query> = {};
  const given = Object.entries(map(own(o, 'reads') ?? {}, 'reads'));
  if (given.length > 8) fail('A view reads at most 8 queries');
  for (const [name, q] of given) {
    if (!isVariableName(name) || !isProps(q) || !isSource(q))
      fail(`reads.${name} is not a query`);
    const why = outside(q);
    if (why) fail(`reads.${name}: ${why}`);
    put(reads, name, q as Query);
  }
  return { id: id(o, 'id'), label: text(o, 'label', 24), requires, reads };
}

function template(raw: Json): TemplateDef {
  const o = map(raw, 'A template');
  const files: Record<string, string> = {};
  const given = Object.entries(map(own(o, 'files'), 'files'));
  if (!given.length || given.length > 20) fail('A template has 1 to 20 files');
  for (const [p, body] of given) {
    if (
      normalizePath(p) !== p ||
      isGlob(p) ||
      !isMarkdown(kindOf(p)) ||
      /(?:^|\/)\./u.test(p)
    )
      fail(`${p} in a template must be a Markdown path`);
    if (typeof body !== 'string' || body.length > 20_000)
      fail(`${p} in a template is too long`);
    put(files, p, body as string);
  }
  const open = text(o, 'open', 200);
  if (!Object.hasOwn(files, open)) fail('A template opens one of its files');
  const description = text(o, 'description', 200, '');
  return {
    id: id(o, 'id'),
    label: text(o, 'label', 40),
    ...(description ? { description } : {}),
    open,
    files,
  };
}

export function readManifest(raw: unknown): ExtensionManifest {
  const o = map(raw as Json, 'The manifest');
  if (own(o, 'api') !== EXTENSION_API) fail(`api must be ${EXTENSION_API}`);
  const writes = strings(o, 'writes', 10, KEY);
  const kept = writes.find((k) => RESERVED.includes(k));
  if (kept) fail(`${kept} can't be written by an extension`);
  const exports = list(o, 'exports', 10).map((e): ExportDef => {
    const x = map(e, 'An export');
    const type = text(x, 'type', 80);
    if (!Object.hasOwn(EXPORT_TYPES, type)) fail(`${type} can't be exported`);
    return { id: id(x, 'id'), label: text(x, 'label', 40), type };
  });
  const version = text(o, 'version', 40);
  if (!/^\d+\.\d+\.\d+[\w.-]*$/u.test(version))
    fail('version must look like 1.0.0');
  return {
    api: EXTENSION_API,
    name: id(o, 'name'),
    title: text(o, 'title', 60),
    version,
    description: text(o, 'description', 400, ''),
    views: list(o, 'views', 10).map(view),
    writes,
    images: strings(o, 'images', 10, /^[A-Za-z_]\w*(?:\.[\w-]+){0,4}$/u),
    creates: own(o, 'creates') === true,
    exports,
    templates: list(o, 'templates', 10).map(template),
  };
}

/** Reads and checks an `.extension.json` bundle. */
export function readExtension(source: string): Extension {
  if (source.length > MAX_EXTENSION) fail('The bundle is larger than 1 MB');
  let raw: Json;
  try {
    raw = readJson(source);
  } catch (e) {
    return fail(`The bundle can't be read: ${firstLine(e)}`);
  }
  const o = map(raw, 'The bundle');
  const code = text(o, 'code', MAX_EXTENSION);
  // Frames rewrite these, which breaks regular expressions.
  if (/<(\/script|!--)/iu.test(code))
    fail('code holds "<!--" or "</script"; write the < as \\x3c');
  return {
    manifest: readManifest(own(o, 'manifest')),
    code,
    css: text(o, 'css', MAX_EXTENSION, ''),
    hash: sha256Of(source),
  };
}

/** The first view of a manifest that shows the document at `path`. */
export function viewFor(
  m: ExtensionManifest,
  path: string,
  meta: Record<string, unknown>,
): ViewDef | undefined {
  if (kindOf(path) !== 'document') return undefined;
  return m.views.find((v) =>
    v.requires.every(
      (k) => Object.hasOwn(meta, k) && meta[k] !== null && meta[k] !== false,
    ),
  );
}
