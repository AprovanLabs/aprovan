import { dirOf, kindOf, nameOf, stemOf, type FileKind } from './files.js';
import { resolveRef, splitRef } from './refs.js';
import { builtinData, typedStem } from './typed/names.js';

/** Kinds that can own a folder of the same name. Earlier kinds win. */
const OWNERS: FileKind[] = ['document', 'deck', 'widget', 'html', 'whiteboard'];

const isReadme = (path: string): boolean =>
  nameOf(path).toLowerCase() === 'readme.md';

export interface Located {
  path: string;
  hash?: string;
}

export interface TreeOptions {
  /**
   * Lets a host accept its own ids. Asked with the reference, without its
   * `#hash`, whenever the reference names no file in the tree.
   */
  find?: (ref: string, from: string) => string | undefined;
  /** Files that speak for folders ahead of the usual rules, as packages name. */
  owners?: Record<string, string>;
}

export interface Tree {
  has(path: string): boolean;
  /** The file a reference written in `from` leads to. */
  locate(from: string, ref: string): Located | undefined;
  /** The file that speaks for a folder. '' is the root. */
  owner(dir: string): string | undefined;
  /** The folder a file speaks for. */
  home(path: string): string | undefined;
  /** The nearest file above `path` that owns one of its folders. */
  parent(path: string): string | undefined;
}

/**
 * Indexes the files of a tree. `plan.md` owns `plan/`. Without such a file,
 * `plan/README.md` speaks for `plan/`.
 */
export function fileTree(
  paths: Iterable<string>,
  options: TreeOptions = {},
): Tree {
  const files = new Set(paths);
  const sorted = [...files].sort();
  const owners = new Map<string, string>();
  const homes = new Map<string, string>();
  const claim = (dir: string, path: string): void => {
    if (owners.has(dir)) return;
    owners.set(dir, path);
    homes.set(path, dir);
  };
  for (const [dir, p] of Object.entries(options.owners ?? {}))
    if (files.has(p) && !homes.has(p)) claim(dir, p);
  for (const kind of OWNERS)
    for (const p of sorted)
      if (kindOf(p) === kind && !isReadme(p)) claim(stemOf(p), p);
  for (const p of sorted) if (builtinData(p)) claim(typedStem(p), p);
  for (const p of sorted) if (isReadme(p)) claim(dirOf(p), p);

  return {
    has: (path) => files.has(path),
    owner: (dir) => owners.get(dir),
    home: (path) => homes.get(path),
    parent: (path) => {
      for (let dir = dirOf(path); dir; dir = dirOf(dir)) {
        const o = owners.get(dir);
        if (o !== undefined && o !== path) return o;
      }
      return undefined;
    },
    locate: (from, ref) => {
      const t = resolveRef(from, ref);
      const { hash, suffix } = splitRef(ref);
      const at = (path: string): Located => (hash ? { path, hash } : { path });
      if (t.type === 'local' && files.has(t.path)) return at(t.path);
      const r = ref.trim();
      const found =
        r &&
        options.find?.(suffix ? r.slice(0, r.length - suffix.length) : r, from);
      if (found) return at(found);
      const page = t.type === 'local' ? owners.get(t.path) : undefined;
      return page === undefined ? undefined : at(page);
    },
  };
}
