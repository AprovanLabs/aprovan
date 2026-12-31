import { relativePath } from './files.js';
import { encodePath, plainPath, resolveRef, splitRef } from './refs.js';
import { fileTree, type Tree } from './tree.js';

/** Moves of files or folders, as old path to new path. */
export type Moves =
  | Record<string, string>
  | ((path: string) => string | undefined);

function movedTo(moves: Moves): (path: string) => string {
  if (typeof moves === 'function') return (p) => moves(p) ?? p;
  const keys = Object.keys(moves).sort((a, b) => b.length - a.length);
  return (p) => {
    const k = keys.find((m) => p === m || p.startsWith(`${m}/`));
    return k === undefined ? p : moves[k]! + p.slice(k.length);
  };
}

export interface Follow {
  plain?: boolean;
  dotted?: boolean;
}

/** Rewrites references held in `from` so they survive `moves`. */
export function follower(
  from: string,
  moves: Moves,
  tree?: Tree,
): (ref: string, how?: Follow) => string | undefined {
  const now = movedTo(moves);
  const here = now(from);
  return (ref, { plain, dotted }: Follow = {}) => {
    const t = resolveRef(from, ref);
    const parts = splitRef(ref);
    // Host ids and outside addresses don't depend on where files are.
    if (t.type !== 'local' || !parts.path) return undefined;
    let dest = now(t.path);
    let folder = parts.path.endsWith('/');
    if (tree) {
      const hit = tree.locate(from, ref);
      if (!hit) return undefined;
      if (hit.path !== t.path) {
        if (tree.owner(t.path) !== hit.path) return undefined;
        const there = now(hit.path);
        const home = fileTree([there]).home(there);
        if (there === hit.path) dest = t.path;
        else if (home) dest = home;
        else {
          dest = there;
          folder = false;
        }
      }
    }
    const again = resolveRef(here, ref);
    if (again.type === 'local' && again.path === dest) return undefined;
    const write = plain ? plainPath : encodePath;
    const rooted = parts.path.startsWith('/');
    let path = rooted ? `/${write(dest)}` : write(relativePath(here, dest));
    if (
      !rooted &&
      !/^\.\.?(?:\/|$)/u.test(path) &&
      (parts.path.startsWith('./') || dotted)
    )
      path = `./${path}`;
    if (folder && !path.endsWith('/')) path += '/';
    return path + parts.suffix;
  };
}

/** Where a path ends up after `moves`. */
export const destination = (moves: Moves): ((path: string) => string) =>
  movedTo(moves);
