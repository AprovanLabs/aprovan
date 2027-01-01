// `docpack.yaml` turns the folder that holds it into a package.
import { isCore } from '../blocks.js';
import { natural } from '../data/read.js';
import { dirOf, joinPath, nameOf, normalizePath } from '../files.js';
import { firstLine, isProps, own, put, readProps, type Json, type Props } from '../json.js';
import type { Ref } from '../links.js';
import { strings } from '../outline.js';
import { VERSION, type Problem } from '../parse.js';
import { formatRef, resolveRef, splitRef } from '../refs.js';
import { applyMeta, fail, fresh, problem, rewrite } from '../typed/model.js';

export const MANIFEST = 'docpack.yaml';
export const MAX_MANIFEST = 32 * 1024;

export interface PackExtension {
  version: string;
  sha256?: string;
}

export interface Manifest {
  version: number;
  id?: string;
  title: string;
  summary: string;
  tags: string[];
  /** Relative to the package. */
  open?: string;
  order: string[];
  import: Record<string, string>;
  extensions: Record<string, PackExtension>;
  readOnly: boolean;
  problems: Problem[];
  raw: Props;
}

export const isManifest = (path: string): boolean => nameOf(path) === MANIFEST;

const isFileImport = (v: string): boolean => /^(?:\.{1,2})?\//u.test(v);

/** A path inside the package, normalized. */
function inside(v: Json | undefined): string | undefined {
  if (typeof v !== 'string' || !v.trim() || /^[/\\]|^[a-z][\w+.-]*:/iu.test(v) || v.includes('\\')) return undefined;
  return normalizePath(v) || undefined;
}

function imports(raw: Json | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (isProps(raw))
    for (const [k, v] of Object.entries(raw))
      if (/^[A-Za-z][\w-]*$/u.test(k) && !isCore(k) && typeof v === 'string' && v.trim()) put(out, k, v.trim());
  return out;
}

export function readPack(text: string, dir = ''): Manifest {
  const problems: Problem[] = [];
  let raw: Props = {};
  let readOnly = false;
  try {
    if (text.length > MAX_MANIFEST) throw new Error('it is larger than 32 KB');
    raw = readProps(text);
  } catch (e) {
    readOnly = true;
    problems.push(problem('syntax', `${MANIFEST} can't be read: ${firstLine(e)}`));
  }
  const str = (k: string): string => (typeof own(raw, k) === 'string' ? (raw[k] as string).trim() : '');
  const v = own(raw, 'doc');
  const version = Number.isInteger(v) && (v as number) >= 1 ? (v as number) : 1;
  if (!readOnly && v !== version) problems.push(problem('version', 'doc must be a whole number, 1 or more'));
  if (version > VERSION) {
    readOnly = true;
    problems.push(problem('newer-version', `This package uses version ${version} and opens read-only`, 'warning'));
  }
  const path = (x: Json, k: string): string | undefined => {
    const p = inside(x);
    if (!p) problems.push(problem('ref', `${k}: ${String(x)} must be a path inside the package`, 'warning'));
    return p;
  };
  const o = own(raw, 'open');
  const open = o === undefined || o === null ? undefined : path(o, 'open');
  const order = strings(own(raw, 'order')).flatMap((x) => path(x, 'order') ?? []);
  const extensions: Record<string, PackExtension> = {};
  const ext = own(raw, 'extensions');
  if (isProps(ext))
    for (const [k, e] of Object.entries(ext))
      if (isProps(e) && typeof e['version'] === 'string')
        put(extensions, k, {
          version: e['version'],
          ...(typeof e['sha256'] === 'string' && /^[0-9a-f]{64}$/u.test(e['sha256']) ? { sha256: e['sha256'] } : {}),
        });
  const id = str('id');
  return {
    version,
    ...(id ? { id } : {}),
    title: str('title') || nameOf(dir) || 'Package',
    summary: str('summary'),
    tags: strings(own(raw, 'tags')),
    ...(open ? { open } : {}),
    order,
    import: imports(own(raw, 'import')),
    extensions,
    readOnly,
    problems,
    raw,
  };
}

export const writePack = (m: Props): string => fresh({ doc: VERSION, ...m }, 'yaml');

export function setPack(text: string, changes: Record<string, Json | undefined>): string {
  const m = readPack(text);
  if (m.readOnly) fail(`${MANIFEST} is read-only here`);
  return rewrite(text, 'yaml', applyMeta(m.raw, changes));
}

/** The manifest of the package that holds `path`. */
export function manifestFor(path: string, has: (p: string) => boolean): string | undefined {
  for (let dir = dirOf(path); ; dir = dirOf(dir)) {
    const m = joinPath(dir, MANIFEST);
    if (has(m)) return m;
    if (!dir) return undefined;
  }
}

/** The files of a package in reading order, as tree paths. */
export function packOrder(dir: string, m: Manifest, paths: Iterable<string>): string[] {
  const all = [...paths].filter((p) => (!dir || p.startsWith(`${dir}/`)) && p !== joinPath(dir, MANIFEST));
  const set = new Set(all);
  const first = [...new Set(m.order.map((p) => joinPath(dir, p)))].filter((p) => set.has(p));
  const taken = new Set(first);
  return [...first, ...all.filter((p) => !taken.has(p)).sort(natural)];
}

/** The file shown for a package, as a tree path. */
export function packOpen(dir: string, m: Manifest, has: (p: string) => boolean): string | undefined {
  return [m.open, 'README.md', ...m.order]
    .flatMap((p) => (p ? [joinPath(dir, p)] : []))
    .find((p) => has(p) && !isManifest(p));
}

/** Block names available in a file: its package's, then its own. */
export function importsOf(
  path: string,
  meta: Props,
  files: { text(p: string): string | undefined },
): Record<string, string> {
  const out: Record<string, string> = {};
  let text: string | undefined;
  const at = manifestFor(path, (p) => (text = files.text(p)) !== undefined);
  if (at && text !== undefined)
    for (const [k, v] of Object.entries(readPack(text).import)) {
      if (!isFileImport(v)) {
        put(out, k, v);
        continue;
      }
      const t = resolveRef(at, v);
      if (t.type !== 'local') continue;
      const rooted = splitRef(v).path.startsWith('/');
      const r = formatRef(path, t.path, { plain: true, rooted, ...(t.hash ? { hash: t.hash } : {}) });
      put(out, k, rooted || r.startsWith('../') ? r : `./${r}`);
    }
  for (const [k, v] of Object.entries(imports(own(meta, 'import')))) put(out, k, v);
  return out;
}

/** The file an import names, or undefined for a packaged widget. */
export const importedFile = (v: string | undefined): string | undefined =>
  v !== undefined && isFileImport(v) ? v : undefined;

export function relinkManifest(path: string, text: string, to: (r: Ref) => string | undefined): string {
  const m = readPack(text, dirOf(path));
  if (m.readOnly) return text;
  let changed = false;
  const one = (ref: string, kind: Ref['kind'], key?: string): string => {
    const next = to({ ref, kind, start: 0, end: 0, ...(key ? { key } : {}) });
    if (next === undefined || next === ref) return ref;
    if (kind === 'meta' && !inside(next)) return ref;
    changed = true;
    return next;
  };
  const c: Record<string, Json> = {};
  if (m.open) c['open'] = one(m.open, 'meta', 'open');
  if (m.order.length) c['order'] = m.order.map((p) => one(p, 'meta', 'order'));
  const imp = own(m.raw, 'import');
  if (isProps(imp))
    c['import'] = Object.fromEntries(
      Object.entries(imp).map(([k, v]) => [k, typeof v === 'string' && isFileImport(v) ? one(v, 'import', k) : v]),
    );
  return changed ? setPack(text, c) : text;
}

export function manifestRefs(text: string): Ref[] {
  const out: Ref[] = [];
  relinkManifest(MANIFEST, text, (r) => void out.push(r));
  return out;
}
