import { dirOf, joinPath, normalizePath, relativePath } from './files.js';

export type Target =
  /** A place in the tree. `path` is '' for the root. */
  | { type: 'local'; path: string; hash?: string }
  /** An address outside the tree. */
  | { type: 'external'; url: string }
  | { type: 'invalid'; reason: 'empty' | 'outside' | 'unsafe' };

const SCHEME = /^([a-z][a-z\d+.-]*):/iu;
const UNSAFE = ['javascript', 'vbscript', 'data', 'file', 'blob'];

const decode = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

export interface RefParts {
  /** The decoded path as written. */
  path: string;
  /** `?query`, kept as written. */
  query: string;
  /** The decoded fragment, without `#`. */
  hash: string;
  /** `?query#hash`, kept as written. */
  suffix: string;
}

export function splitRef(ref: string): RefParts {
  const r = ref.trim();
  const at = r.search(/[#?]/u);
  if (at < 0) return { path: decode(r), query: '', hash: '', suffix: '' };
  const suffix = r.slice(at);
  const h = suffix.indexOf('#');
  return {
    path: decode(r.slice(0, at)),
    query: h < 0 ? suffix : suffix.slice(0, h),
    hash: h < 0 ? '' : decode(suffix.slice(h + 1)),
    suffix,
  };
}

const local = (path: string, hash: string): Target =>
  hash ? { type: 'local', path, hash } : { type: 'local', path };

/**
 * Where a reference written in the file `from` leads. Relative paths start
 * at that file's folder and paths with a leading `/` at the tree's root.
 */
export function resolveRef(from: string, ref: string): Target {
  const r = ref.trim();
  if (!r) return { type: 'invalid', reason: 'empty' };
  // Browsers ignore control characters and spaces inside a scheme.
  const scheme = SCHEME.exec(r.replace(/[\u0000- \u007f]/gu, ''))?.[1];
  if (scheme) {
    if (UNSAFE.includes(scheme.toLowerCase()) || !SCHEME.test(r))
      return { type: 'invalid', reason: 'unsafe' };
    return { type: 'external', url: r };
  }
  if (/^[/\\]{2}/u.test(r) || r.startsWith('\\'))
    return { type: 'invalid', reason: 'unsafe' };
  const { path, hash } = splitRef(r);
  if (!path) return local(from, hash);
  const to = normalizePath(
    path.startsWith('/') ? path : joinPath(dirOf(from), path),
  );
  return to === undefined
    ? { type: 'invalid', reason: 'outside' }
    : local(to, hash);
}

/** A path written so that it reads back unchanged in any reference. */
export function encodePath(path: string): string {
  return path
    .split('/')
    .map((part) =>
      encodeURIComponent(part).replace(
        /[!'()*]/gu,
        (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
      ),
    )
    .join('/')
    .replace(/%(2C|40|3D|2B|24|3A)/gu, (m, _h, at: number, all: string) =>
      // A colon in the first segment would read as a scheme.
      m === '%3A' && !all.slice(0, at).includes('/')
        ? m
        : decodeURIComponent(m),
    );
}

const hex = (c: string): string =>
  `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`;

/**
 * A path for a reference held in a prop or on a whiteboard. Only characters
 * that would change its meaning are encoded.
 */
export function plainPath(path: string): string {
  const out = path
    .replace(/[%#?\\\u0000-\u001f\u007f]/gu, hex)
    .replace(/^\s+|\s+$/gu, (w) => encodeURIComponent(w));
  return SCHEME.test(out.replace(/[\u0000- \u007f]/gu, ''))
    ? out.replace(':', '%3A')
    : out;
}

export interface RefStyle {
  hash?: string;
  /** Start at the tree's root with `/`. */
  rooted?: boolean;
  /** For a prop or a whiteboard, where spaces need no encoding. */
  plain?: boolean;
}

/** A reference from the file `from` to `to`. */
export function formatRef(
  from: string,
  to: string,
  { hash, rooted, plain }: RefStyle = {},
): string {
  const write = plain ? plainPath : encodePath;
  const tail = hash ? `#${write(hash)}` : '';
  if (to === from && hash && !rooted) return tail;
  return (rooted ? `/${write(to)}` : write(relativePath(from, to))) + tail;
}
