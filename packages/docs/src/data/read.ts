import { parseAllDocuments } from 'yaml';
import { encodingOf } from '../typed/names.js';
import {
  DocError,
  firstLine,
  isProps,
  own,
  plain,
  type Json,
} from '../json.js';

/** Reads a JSON or YAML file. Several YAML documents become a list. */
export function readData(path: string, text: string): Json {
  try {
    if (encodingOf(path) === 'json') return plain(JSON.parse(text));
    const docs = parseAllDocuments(text, { logLevel: 'error', schema: 'core' });
    const all = (Array.isArray(docs) ? docs : [docs]).map((d) => {
      if (d.errors[0]) throw d.errors[0];
      return d.toJS({ maxAliasCount: 50 }) as unknown;
    });
    return plain(all.length > 1 ? all : (all[0] ?? null));
  } catch (e) {
    throw new DocError('invalid', `${path} can't be read: ${firstLine(e)}`);
  }
}

/**
 * The part of a value a JSON Pointer such as `/services/0` names, or
 * undefined when there is none.
 */
export function select(value: Json, pointer: string): Json | undefined {
  if (!pointer) return value;
  if (!pointer.startsWith('/')) return undefined;
  let at: Json | undefined = value;
  for (const raw of pointer.slice(1).split('/')) {
    const k = raw.replace(/~1/gu, '/').replace(/~0/gu, '~');
    if (Array.isArray(at))
      at = /^(?:0|[1-9]\d*)$/u.test(k) ? at[Number(k)] : undefined;
    else if (isProps(at)) at = own(at, k);
    else return undefined;
    if (at === undefined) return undefined;
  }
  return at;
}

const chunks = (s: string): string[] =>
  s.toLowerCase().match(/\d+|\D+/gu) ?? [];

/** Orders text so that `2` comes before `10`, the same everywhere. */
export function natural(a: string, b: string): number {
  if (a === b) return 0;
  const [x, y] = [chunks(a), chunks(b)];
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const [p, q] = [x[i]!, y[i]!];
    if (p === q) continue;
    if (/^\d/u.test(p) && /^\d/u.test(q)) {
      const [m, n] = [p.replace(/^0+/u, ''), q.replace(/^0+/u, '')];
      if (m.length !== n.length) return m.length - n.length;
      if (m !== n) return m < n ? -1 : 1;
    } else return p < q ? -1 : 1;
  }
  return x.length - y.length || (a < b ? -1 : 1);
}
