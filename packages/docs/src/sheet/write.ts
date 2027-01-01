// Writes workbooks with one row per line, and reads that form quickly.
import { stringify } from 'yaml';
import { equal, isProps, own, plain, put, type Json, type Props } from '../json.js';
import { eolOf, withEol } from '../markdown.js';
import { ordered } from '../typed/model.js';
import type { Encoding } from '../typed/names.js';
import { patchYaml, splitEntries } from '../yaml.js';
import { trim, type Cell } from './model.js';

const SHEET_KEYS = ['version', 'names', 'tabs'];
const TAB_KEYS = ['id', 'title', 'header', 'from', 'fields', 'freeze', 'columns', 'styles', 'rows', 'widgets'];
const WIDGET_KEYS = ['id', 'at', 'block'];

function inOrder(o: Props, keys: string[]): [string, Json][] {
  const out: [string, Json][] = [];
  for (const k of keys) if (own(o, k) !== undefined) out.push([k, o[k]!]);
  for (const [k, v] of Object.entries(o)) if (!keys.includes(k) && v !== undefined) out.push([k, v]);
  return out;
}

/** JSON that YAML also reads the same way. */
const json = (v: Json): string =>
  JSON.stringify(v).replace(/[\u007f-\u009f\u2028\u2029\ufffe\uffff]/gu, (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);

const row = (r: Json): string => (Array.isArray(r) ? `[${r.map(json).join(', ')}]` : json(r));

let loose = false;
const rowsOf = (v: Json): Json[] =>
  !loose && (v as Json[]).every(Array.isArray) ? trim(v as Cell[][]) : (v as Json[]);

const key = (k: string): string => {
  const plain = /^[A-Za-z_][\w-]*$/u.test(k) ? stringify(k).trimEnd() : '';
  return plain === k ? k : json(k);
};

const yaml = (v: Json, pad: string): string =>
  stringify(v, { lineWidth: 0, collectionStyle: 'any' })
    .trimEnd()
    .split('\n')
    .map((l, i) => (i ? pad + l : l))
    .join('\n');

/** A short mapping or list on one line. */
function flow(v: Json): string {
  if (Array.isArray(v)) return `[${v.map(flow).join(', ')}]`;
  if (isProps(v)) {
    const e = Object.entries(v);
    return e.length ? `{ ${e.map(([k, x]) => `${key(k)}: ${flow(x)}`).join(', ')} }` : '{}';
  }
  if (typeof v !== 'string') return json(v);
  const plain = stringify(v, { lineWidth: 0 }).replace(/\n$/u, '');
  return /^[\p{L}_$][\p{L}\p{N}_ .!$/-]*$/u.test(plain) ? plain : json(v);
}

const flat = (v: Json): boolean =>
  isProps(v) && Object.values(v).every((x) => x === null || typeof x !== 'object');

function entry(k: string, v: Json, pad: string): string {
  if (flat(v)) return `${key(k)}: ${flow(v)}`;
  if (Array.isArray(v) && v.every((x) => x === null || typeof x !== 'object')) return `${key(k)}: ${flow(v)}`;
  const nested = (isProps(v) && Object.keys(v).length) || (Array.isArray(v) && v.length);
  if (nested) return `${key(k)}:\n${pad}  ${yaml(v, `${pad}  `)}`;
  if (typeof v === 'string') {
    const one = stringify(v, { lineWidth: 0 }).replace(/\n$/u, '');
    return `${key(k)}: ${one.includes('\n') || /[\u0085\u2028\u2029]/u.test(one) ? json(v) : one}`;
  }
  return `${key(k)}: ${yaml(v, pad)}`;
}

function block(entries: [string, Json][], pad: string, each: (k: string, v: Json) => string): string {
  return entries.map(([k, v], i) => (i ? pad : '') + each(k, v)).join('\n');
}

function list(k: string, items: Json[], pad: string, each: (x: Json, pad: string) => string): string {
  if (!items.length) return `${k}: []`;
  const inner = `${pad}  `;
  return `${k}:\n${items.map((x) => `${inner}- ${each(x, `${inner}  `)}`).join('\n')}`;
}

function tabYaml(t: Json, pad: string): string {
  if (!isProps(t)) return yaml(t, pad);
  return block(inOrder(t, TAB_KEYS), pad, (k, v) => {
    if (k === 'rows' && Array.isArray(v)) return list(k, rowsOf(v), pad, row);
    if (k === 'styles' && Array.isArray(v)) return list(k, v, pad, (x, p) => (flat(x) ? flow(x) : yaml(x, p)));
    if (k === 'columns' && isProps(v) && Object.keys(v).length)
      return `columns:\n${Object.entries(v).map(([c, x]) => `${pad}  ${entry(c, x, `${pad}  `)}`).join('\n')}`;
    if (k === 'widgets' && Array.isArray(v))
      return list(k, v, pad, (x, p) => (isProps(x) ? block(inOrder(x, WIDGET_KEYS), p, (a, b) => entry(a, b, p)) : yaml(x, p)));
    return entry(k, v, pad);
  });
}

function sheetYaml(s: Json): string {
  if (!isProps(s) || !Object.keys(s).length) return entry('sheet', s, '') + '\n';
  return `sheet:\n  ${block(inOrder(s, SHEET_KEYS), '  ', (k, v) =>
    k === 'tabs' && Array.isArray(v) ? list(k, v, '  ', tabYaml) : entry(k, v, '  '),
  )}\n`;
}

function objJson(entries: [string, Json][], pad: string, each: (k: string, v: Json, p: string) => string): string {
  if (!entries.length) return '{}';
  const p = `${pad}  `;
  return `{\n${entries.map(([k, v]) => `${p}${json(k)}: ${each(k, v, p)}`).join(',\n')}\n${pad}}`;
}
const anyJson = (v: Json, p: string): string => JSON.stringify(v, null, 2).split('\n').join(`\n${p}`);
const listJson = (items: Json[], p: string, each: (x: Json, p: string) => string): string =>
  items.length ? `[\n${items.map((x) => `${p}  ${each(x, `${p}  `)}`).join(',\n')}\n${p}]` : '[]';

const sheetJson = (s: Json, p: string): string =>
  !isProps(s)
    ? anyJson(s, p)
    : objJson(inOrder(s, SHEET_KEYS), p, (k, v, q) =>
        k === 'tabs' && Array.isArray(v)
          ? listJson(v, q, (t, r) =>
              !isProps(t)
                ? anyJson(t, r)
                : objJson(inOrder(t, TAB_KEYS), r, (a, b, u) =>
                    a === 'rows' && Array.isArray(b) ? listJson(rowsOf(b), u, row) : anyJson(b, u),
                  ),
            )
          : anyJson(v, q),
      );

/** The root keys before a trailing `sheet`, read without parsing the rows. */
function headOf(before: string, eol: string, was: Props | undefined, meta: Props) {
  if (!before.trim()) return undefined;
  const at = /(?:^|\n)sheet:[ \t]*(?:#.*)?\r?(?:\n|$)/u.exec(before);
  if (at && was) {
    const cut = at.index + (at[0][0] === '\n' ? 1 : 0);
    const tail = before.slice(cut);
    const rest = tail.slice(tail.indexOf('\n') + 1 || tail.length);
    if (!/^[^\s#-]/mu.test(rest)) {
      const top = before.slice(0, cut);
      const split = top.trim() ? splitEntries(top, eol) : { lead: top, entries: [] };
      if (split && split.entries.every((e) => equal(e.value, own(was, e.key))) && Object.keys(meta).every((k) => !Object.hasOwn(was, k) || split.entries.some((e) => e.key === k)))
        return { ...split, tail: /\n$/u.test(tail) ? tail : tail + eol };
    }
  }
  const split = splitEntries(before, eol);
  if (!split || !split.entries.every((e, i) => e.key !== 'sheet' || i === split.entries.length - 1)) return undefined;
  return { lead: split.lead, entries: split.entries.filter((e) => e.key !== 'sheet'), tail: split.entries.find((e) => e.key === 'sheet')?.text };
}

/**
 * The text of a whole workbook file. Untouched root keys keep their text.
 * `keep` leaves empty trailing cells in place.
 */
export function writeRoot(root: Props, enc: Encoding, before = '', was?: Props, keep = false): string {
  loose = keep;
  try {
    return write(root, enc, before, was);
  } finally {
    loose = false;
  }
}

function write(root: Props, enc: Encoding, before: string, was: Props | undefined): string {
  const eol = eolOf(before);
  const all = ordered(root);
  if (was && before.trim() && !loose && equal(was, root)) return before;
  if (enc === 'json')
    return withEol(`${objJson(Object.entries(all), '', (k, v, p) => (k === 'sheet' ? sheetJson(v, p) : anyJson(v, p)))}\n`, eol);
  const { sheet, ...meta } = all;
  const tail = sheet === undefined ? '' : withEol(sheetYaml(sheet), eol);
  const head = headOf(before, eol, was, meta);
  if (head !== undefined) {
    const changes: Record<string, Json | undefined> = {};
    for (const e of head.entries) if (!Object.hasOwn(meta, e.key)) changes[e.key] = undefined;
    for (const [k, v] of Object.entries(meta)) put(changes as Props, k, v);
    const text = head.lead + head.entries.map((e) => e.text).join('');
    const body = !loose && head.tail !== undefined && sheet !== undefined && was && equal(own(was, 'sheet'), sheet) ? head.tail : tail;
    return (Object.keys(changes).length ? patchYaml(text, changes, eol) : text) + body;
  }
  const top = Object.keys(meta).length ? stringify(meta, { lineWidth: 0 }) : '';
  return withEol(top, eol) + tail;
}

/**
 * Reads YAML quickly when its rows are JSON arrays, one per line. Returns
 * undefined when the text needs the full parser.
 */
export function fastYaml(text: string, parse: (t: string) => Props): Props | undefined {
  if (text.length < 20_000) return undefined;
  const lines = text.split('\n');
  const runs: Json[][] = [];
  const out: string[] = [];
  const MARK = '__aprovan_rows_';
  if (text.includes(MARK)) return undefined;
  try {
    for (let i = 0; i < lines.length; i++) {
      const m = /^( *)rows:[ ]*\r?$/u.exec(lines[i]!);
      if (!m) {
        out.push(lines[i]!);
        continue;
      }
      const run: Json[] = [];
      let lead: string | undefined;
      let j = i + 1;
      for (; j < lines.length; j++) {
        const l = lines[j]!.replace(/\r$/u, '');
        const x = /^( *- )\[/u.exec(l);
        if (!x || (lead !== undefined && x[1] !== lead) || x[1]!.length < m[1]!.length) break;
        lead = x[1];
        const v = JSON.parse(l.slice(lead!.length)) as Json;
        if (!Array.isArray(v)) return undefined;
        run.push(v);
      }
      const after = /^( *)(\S)/u.exec(lines[j] ?? '');
      if (!run.length) return undefined;
      if (j < lines.length - 1 || (j < lines.length && lines[j] !== '')) {
        if (!after || after[2] === '#' || after[1]!.length > m[1]!.length || (after[1]!.length === m[1]!.length && after[2] === '-')) return undefined;
      }
      out.push(`${m[1]}rows: ${MARK}${runs.length}`);
      runs.push(run);
      i = j - 1;
    }
  } catch {
    return undefined;
  }
  if (!runs.length) return undefined;
  let root: Props;
  try {
    root = parse(out.join('\n'));
  } catch {
    return undefined;
  }
  const sheet = own(root, 'sheet');
  const tabs = isProps(sheet) ? own(sheet, 'tabs') : undefined;
  let n = 0;
  if (Array.isArray(tabs))
    for (const t of tabs)
      if (isProps(t) && typeof t['rows'] === 'string' && t['rows'].startsWith(MARK)) {
        t['rows'] = runs[Number(t['rows'].slice(MARK.length))]!;
        n++;
      }
  if (n !== runs.length) return undefined;
  try {
    return plain(root) as Props;
  } catch {
    return undefined;
  }
}
