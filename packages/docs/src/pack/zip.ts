// Carries a package between trees as one zip file.
import { headOf, setMeta } from '../edit.js';
import { dirOf, isMarkdown, isMedia, joinPath, kindOf, nameOf, normalizePath } from '../files.js';
import { own, readProps, type Props } from '../json.js';
import { refsOf, relink, type Ref, type RefOptions } from '../links.js';
import { parse, type Doc } from '../parse.js';
import { resolveRef, splitRef } from '../refs.js';
import { mapSources, splitGlob } from '../sources.js';
import { adapterFor, fileRefs, readFile, relinkFile } from '../typed/index.js';
import { decode, encode, refuse, unzip, zip, zipPaths, type ZipEntry, type ZipLimits } from './archive.js';
import { isManifest, MANIFEST, readPack, setPack, writePack, type Manifest } from './manifest.js';

export { unzip, zip, type ZipEntry, type ZipLimits };

export const PACK_LIMITS: ZipLimits = { bytes: 64 * 1024 * 1024, files: 1000 };

export interface PackFile {
  /** Relative to the package. */
  path: string;
  content: string | Uint8Array;
}
export interface Skipped {
  path: string;
  reason: string;
}
/** A reference that leads out of its package. */
export interface Leaving {
  from: string;
  ref: string;
}

export interface Exported {
  zip: Uint8Array;
  /** A suggested file name. */
  name: string;
  files: number;
  leaving: Leaving[];
}

export interface Imported {
  /** The archive's top folder, or '' when the files sat at its root. */
  folder: string;
  manifest: Manifest;
  files: PackFile[];
  skipped: Skipped[];
  /** Files that hold code, which hosts should keep from running. */
  held: string[];
  leaving: Leaving[];
}

export interface ImportOptions {
  /** Why the host can't store a file, or undefined when it can. */
  accepts?(path: string, size: number): string | undefined;
  /** Checks a file's content. A reason skips it. */
  check?(file: PackFile): string | undefined;
  /** A fresh id for each document. */
  newId?(): string;
  /** The name to use when the archive has no top folder. */
  name?: string;
  limits?: Partial<ZipLimits>;
  refs?: RefOptions;
}

const isCode = (path: string): boolean => /\.(?:[cm]?ts)$/iu.test(path);
const runs = (path: string): boolean => {
  const k = kindOf(path);
  return k === 'widget' || k === 'html';
};
const litter = (path: string): boolean =>
  path.startsWith('__MACOSX/') ||
  path.split('/').some((p) => p === '.DS_Store' || p === 'Thumbs.db' || p === 'desktop.ini');

const random = (): string => {
  const c = (globalThis as { crypto?: { getRandomValues(a: Uint8Array): Uint8Array } }).crypto;
  const b = new Uint8Array(5);
  if (c) c.getRandomValues(b);
  else b.forEach((_, i) => (b[i] = Math.floor(Math.random() * 256)));
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
};

const read = (text: string): Doc => parse(text, { lenient: true });

function refsIn(path: string, text: string, o?: RefOptions): Ref[] {
  try {
    return isMarkdown(kindOf(path)) ? refsOf(read(text), o) : fileRefs(path, text);
  } catch {
    return [];
  }
}

function metaIn(path: string, text: string): Props {
  if (isMarkdown(kindOf(path))) return read(text).meta;
  return readFile(path, text)?.meta ?? {};
}

/** Whether a reference written in `from` leaves the folder `dir`. */
function leaves(dir: string, from: string, ref: string, glob = false): boolean {
  const r = ref.trim();
  if (!r || r.startsWith('#')) return false;
  let target: string;
  if (glob) {
    const [fixed] = splitGlob(r);
    const t = normalizePath(r.startsWith('/') ? fixed.slice(1) : joinPath(dirOf(from), fixed));
    if (t === undefined) return true;
    target = t;
  } else {
    const t = resolveRef(from, r);
    if (t.type === 'invalid') return t.reason === 'outside';
    if (t.type !== 'local') return false;
    target = t.path;
  }
  return Boolean(dir) && target !== dir && !target.startsWith(`${dir}/`);
}

/** References in these files that lead out of `dir`. Paths are tree paths. */
export function leavingRefs(
  dir: string,
  files: { path: string; content: string | Uint8Array }[],
  o?: RefOptions,
): Leaving[] {
  const out: Leaving[] = [];
  for (const f of files) {
    if (typeof f.content !== 'string') continue;
    const seen = new Set<string>();
    const add = (ref: string, glob = false): void => {
      if (seen.has(ref) || !leaves(dir, f.path, ref, glob)) return;
      seen.add(ref);
      out.push({ from: f.path, ref });
    };
    for (const r of refsIn(f.path, f.content, o)) add(r.ref);
    if (f.content.includes('data'))
      mapSources(own(metaIn(f.path, f.content), 'data'), (ref, _n, glob) => {
        if (glob) add(ref, true);
        return undefined;
      });
  }
  return out;
}

/**
 * Packs the files under `dir` into a zip with one top folder. `files` carry
 * tree paths. References that leave the folder stay as written.
 */
export async function exportPack(
  dir: string,
  files: { path: string; content: string | Uint8Array }[],
  o: { refs?: RefOptions } = {},
): Promise<Exported> {
  const inside = files
    .filter((f) => !dir || f.path.startsWith(`${dir}/`))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const top = nameOf(dir) || 'package';
  const cut = dir ? dir.length + 1 : 0;
  const entries = inside.map((f) => ({
    path: `${top}/${f.path.slice(cut)}`,
    data: typeof f.content === 'string' ? encode(f.content) : f.content,
  }));
  if (entries.length > PACK_LIMITS.files) refuse(`A package holds at most ${PACK_LIMITS.files} files`);
  if (entries.reduce((n, e) => n + e.data.length, 0) > PACK_LIMITS.bytes)
    refuse('A package holds at most 64 MB');
  return {
    zip: await zip(entries),
    name: `${top}.zip`,
    files: entries.length,
    leaving: leavingRefs(dir, inside, o.refs),
  };
}

/** Refuses agent definitions and gives a document a fresh id. */
function freshDoc(path: string, text: string, id: string): string {
  const doc = read(text);
  const head = headOf(doc);
  if (Object.hasOwn(doc.meta, 'agent'))
    refuse(`${path} defines an agent, and agents can't be imported`);
  if (head)
    try {
      readProps(head.inner);
    } catch {
      refuse(`The frontmatter of ${path} can't be read`);
    }
  if (doc.readOnly) refuse(`${path} uses a newer version of the format`);
  return setMeta(doc, { id });
}

function freshData(path: string, text: string, id: string): string {
  if (isManifest(path)) {
    const m = readPack(text, dirOf(path));
    if (m.readOnly) refuse(`${path}: ${m.problems[0]?.message ?? 'read-only'}`);
    return setPack(text, { id });
  }
  const f = readFile(path, text);
  if (!f) return text;
  if (f.readOnly) refuse(`${path}: ${f.problems[0]?.message ?? 'read-only'}`);
  return adapterFor(f).setMeta(f, { id });
}

/** Unpacks and checks a package. Throws when the archive must be refused. */
export async function importPack(archive: Uint8Array, o: ImportOptions = {}): Promise<Imported> {
  const limits = {
    bytes: Math.min(o.limits?.bytes ?? PACK_LIMITS.bytes, PACK_LIMITS.bytes),
    files: Math.min(o.limits?.files ?? PACK_LIMITS.files, PACK_LIMITS.files),
  };
  const listed = zipPaths(archive, limits).filter((e) => !litter(e.path));
  if (!listed.length) refuse('This zip holds no files');
  const code = listed.find((e) => isCode(e.path));
  if (code) refuse(`${code.path} is program code, and code can't be imported`);

  const tops = new Set(listed.map((e) => e.path.split('/')[0]!));
  const folder =
    tops.size === 1 && listed.every((e) => e.path.includes('/')) ? [...tops][0]! : '';
  const inner = (p: string): string => (folder ? p.slice(folder.length + 1) : p);

  const skipped: Skipped[] = [];
  const skip = (path: string, reason: string): void => void skipped.push({ path, reason });
  const entries = await unzip(archive, limits, (p, size) => {
    if (litter(p)) return false;
    const path = inner(p);
    const why = kindOf(path) ? o.accepts?.(path, size) : "This kind of file isn't supported";
    if (why === undefined) return true;
    if (path === MANIFEST) refuse(`${MANIFEST}: ${why}`);
    skip(path, why);
    return false;
  });

  const newId = o.newId ?? random;
  const ids = new Map<string, string>();
  const files: PackFile[] = [];
  for (const e of entries) {
    const path = inner(e.path);
    const kind = kindOf(path);
    let file: PackFile = { path, content: e.data };
    if (!isMedia(kind)) {
      const text = decode(e.data);
      if (text === undefined || text.includes('\0')) {
        if (path === MANIFEST) refuse(`${MANIFEST} isn't UTF-8 text`);
        skip(path, "This isn't UTF-8 text");
        continue;
      }
      file = { path, content: text };
    }
    const why = o.check?.(file);
    if (why !== undefined) {
      if (path === MANIFEST) refuse(`${MANIFEST}: ${why}`);
      skip(path, why);
      continue;
    }
    if (typeof file.content === 'string' && (isMarkdown(kind) || kind === 'data')) {
      const was = isManifest(path) ? readPack(file.content).id : own(metaIn(path, file.content), 'id');
      const id = newId();
      const content = isMarkdown(kind)
        ? freshDoc(path, file.content, id)
        : freshData(path, file.content, id);
      if (typeof was === 'string' && was && content !== file.content && !ids.has(was))
        ids.set(was, id);
      file = { path, content };
    }
    files.push(file);
  }
  if (!files.length) refuse('None of the files in this zip can be kept here');

  // References by id follow the fresh ids.
  const paths = new Set(files.map((f) => f.path));
  const byId = (from: string, r: Ref): string | undefined => {
    if (r.kind === 'data') return undefined;
    const { path, suffix } = splitRef(r.ref);
    const bare = path.replace(/^\//u, '');
    const id = ids.get(bare);
    if (!id || paths.has(joinPath(dirOf(from), bare)) || paths.has(bare)) return undefined;
    return (path.startsWith('/') ? '/' : '') + id + suffix;
  };
  if (ids.size)
    for (const f of files) {
      if (typeof f.content !== 'string') continue;
      const kind = kindOf(f.path);
      if (isMarkdown(kind)) f.content = relink(read(f.content), (r) => byId(f.path, r), o.refs);
      else if (kind !== 'data' || !isManifest(f.path))
        f.content = relinkFile(f.path, f.content, (r) => byId(f.path, r));
    }

  let top = files.find((f) => f.path === MANIFEST);
  const title = folder || o.name?.trim() || 'Package';
  if (!top) {
    top = { path: MANIFEST, content: writePack({ doc: 1, id: newId(), title }) };
    files.unshift(top);
  }
  const base = folder || 'package';
  const placed = files.map((f) => ({ ...f, path: `${base}/${f.path}` }));
  return {
    folder,
    manifest: readPack(top.content as string, title),
    files,
    skipped,
    held: files.filter((f) => runs(f.path)).map((f) => f.path),
    leaving: leavingRefs(base, placed, o.refs).map((l) => ({ ...l, from: l.from.slice(base.length + 1) })),
  };
}
