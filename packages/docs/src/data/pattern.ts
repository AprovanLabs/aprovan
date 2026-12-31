import { RE2JS } from 're2js';
import { dirOf, joinPath, normalizePath } from '../files.js';
import { DocError, put } from '../json.js';
import { splitRef } from '../refs.js';
import { isGlob, splitGlob } from '../sources.js';

export const MAX_PATTERN = 500;
const MAX_PROGRAM = 4000;

const compiled = new Map<string, RE2JS>();

/** Compiles an RE2 expression, which runs in linear time. */
export function regex(source: string): RE2JS {
  let re = compiled.get(source);
  if (re) return re;
  try {
    re = RE2JS.compile(source);
  } catch (e) {
    throw new DocError(
      'invalid',
      `${source} is not a usable pattern: ${String((e as Error).message).replace(/^error parsing regexp: /u, '')}`,
    );
  }
  if (re.programSize() > MAX_PROGRAM)
    throw new DocError('invalid', 'That pattern is too complex');
  if (compiled.size > 500) compiled.clear();
  compiled.set(source, re);
  return re;
}

export function checkMatch(source: string): RE2JS {
  if (source.length > MAX_PATTERN)
    throw new DocError(
      'invalid',
      `match can be at most ${MAX_PATTERN} characters`,
    );
  return regex(source);
}

/** The named groups when `re` matches `text`. */
export function groupsOf(
  re: RE2JS,
  text: string,
): Record<string, string> | undefined {
  const m = re.matcher(text);
  if (!m.find()) return undefined;
  const out: Record<string, string> = {};
  for (const [name, i] of Object.entries(re.namedGroups()))
    put(out, name, m.group(i) ?? '');
  return out;
}

const quote = (s: string): string => s.replace(/[\\.+*?()|[\]{}^$]/gu, '\\$&');

function globSource(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*' && glob[i + 1] === '*') {
      while (glob[i + 1] === '*') i++;
      if (glob[i + 1] === '/') {
        i++;
        out += '(?:.*/)?';
      } else out += '.*';
    } else if (c === '*') out += '[^/]*';
    else if (c === '{' && glob.indexOf('}', i) > i) {
      const end = glob.indexOf('}', i);
      const alts = glob.slice(i + 1, end).split(',');
      out += `(?:${alts.map((a) => globSource(a.replace(/[{}]/gu, ''))).join('|')})`;
      i = end;
    } else out += quote(c);
  }
  return out;
}

export interface Pattern {
  /** The folder every match lies in. */
  dir: string;
  /** The one file named, when there are no wildcards. */
  file?: string;
  test: (path: string) => boolean;
}

export const within = (path: string, dir: string): boolean =>
  !dir || path.startsWith(`${dir}/`);

/** A glob, folder, or path written in the file `from`. */
export function pattern(from: string, written: string): Pattern {
  const g = written.trim();
  if (!g || g.length > MAX_PATTERN)
    throw new DocError(
      'invalid',
      `A file pattern has 1 to ${MAX_PATTERN} characters`,
    );
  const at = (p: string): string => {
    const to = normalizePath(g.startsWith('/') ? p : joinPath(dirOf(from), p));
    if (to === undefined)
      throw new DocError('invalid', `${g} leads outside the tree`);
    return to;
  };
  if (!isGlob(g)) {
    const path = splitRef(g).path;
    const to = at(path);
    if (path.endsWith('/') || /(?:^|\/)\.\.?$/u.test(path))
      return { dir: to, test: (p) => within(p, to) };
    return { dir: dirOf(to), file: to, test: (p) => p === to };
  }
  const [fixed, rest] = splitGlob(g);
  const dir = at(fixed);
  if (/(?:^|\/)\.\.(?:\/|$)/u.test(rest))
    throw new DocError('invalid', `${g} can't use .. after a wildcard`);
  const re = regex(`^${globSource(rest.endsWith('/') ? `${rest}**` : rest)}$`);
  const cut = dir ? dir.length + 1 : 0;
  return { dir, test: (p) => within(p, dir) && re.matches(p.slice(cut)) };
}
