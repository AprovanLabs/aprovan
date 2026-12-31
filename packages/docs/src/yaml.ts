// Splits a YAML mapping into the source of each top-level key, so one key
// can change while the others stay as written.
import { isMap, isScalar, parseDocument, stringify } from 'yaml';
import { equal, readProps, type Json, type Props } from './json.js';
import { lineStart, withEol } from './markdown.js';

export interface Entry {
  key: string;
  /** The lines of this entry, ending with a line break. */
  text: string;
  value: Json;
}

export interface Entries {
  /** Comments and blank lines before the first key. */
  lead: string;
  entries: Entry[];
}

const ended = (s: string, eol: string): string =>
  !s || /[\r\n]$/u.test(s) ? s : s + eol;

/** Undefined when the mapping isn't written one key per line. */
export function splitEntries(text: string, eol = '\n'): Entries | undefined {
  let values: Props;
  try {
    values = readProps(text);
  } catch {
    return undefined;
  }
  const src = ended(text, eol);
  const doc = parseDocument(src, { logLevel: 'error' });
  if (doc.contents === null) return { lead: src, entries: [] };
  if (!isMap(doc.contents) || doc.contents.flow) return undefined;
  const starts: { key: string; at: number }[] = [];
  for (const pair of doc.contents.items) {
    if (!isScalar(pair.key) || !pair.key.range) return undefined;
    const key = String(pair.key.value);
    const at = lineStart(src, pair.key.range[0]);
    if (src.slice(at, pair.key.range[0]).trim() || !Object.hasOwn(values, key))
      return undefined;
    starts.push({ key, at });
  }
  if (starts.length !== Object.keys(values).length) return undefined;
  const entries = starts.map(({ key, at }, i) => ({
    key,
    text: src.slice(at, starts[i + 1]?.at ?? src.length),
    value: values[key]!,
  }));
  // Each entry must mean the same on its own, which rules out shared anchors.
  try {
    if (!entries.every((e) => equal(readProps(e.text)[e.key], e.value)))
      return undefined;
  } catch {
    return undefined;
  }
  return { lead: src.slice(0, starts[0]?.at ?? src.length), entries };
}

export const writeYaml = (v: unknown, eol = '\n'): string =>
  withEol(stringify(v, { lineWidth: 0 }), eol);

/** Sets keys, or removes them when undefined, keeping other keys as written. */
export function patchYaml(
  text: string,
  changes: Record<string, Json | undefined>,
  eol = '\n',
): string {
  const split = splitEntries(text, eol);
  if (split) {
    const left = new Map(Object.entries(changes));
    let out = split.lead;
    for (const e of split.entries) {
      if (!left.has(e.key)) {
        out += e.text;
        continue;
      }
      const v = left.get(e.key);
      left.delete(e.key);
      if (v === undefined) continue;
      out += equal(v, e.value) ? e.text : writeYaml({ [e.key]: v }, eol);
    }
    for (const [k, v] of left)
      if (v !== undefined) out += writeYaml({ [k]: v }, eol);
    return out;
  }
  const doc = parseDocument(text, { logLevel: 'error' });
  for (const [k, v] of Object.entries(changes))
    if (v === undefined) doc.delete(k);
    else doc.set(k, v);
  return withEol(doc.toString({ lineWidth: 0 }), eol);
}
