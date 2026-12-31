// Changes a document in place. Whatever an edit doesn't touch stays exactly
// as written.
import {
  DocError,
  equal,
  isProps,
  own,
  put,
  readProps,
  type Json,
  type Props,
} from './json.js';
import {
  eolOf,
  lineEnd,
  lineStart,
  nextLine,
  openerAt,
  quoteValue,
  withEol,
  writeLabel,
  type Attribute,
  type Opener,
  type Span,
} from './markdown.js';
import { sections } from './outline.js';
import {
  blocksOf,
  layouts,
  parse,
  toBlock,
  type Block,
  type BlockNode,
  type Doc,
  type Layout,
} from './parse.js';
import { patchYaml, writeYaml } from './yaml.js';

/** Replaces the source between `start` and `end`. */
export interface Edit extends Span {
  text: string;
}

export const asDoc = (d: Doc | string): Doc =>
  typeof d === 'string' ? parse(d) : d;

export function editable(d: Doc | string): Doc {
  const doc = asDoc(d);
  if (doc.readOnly)
    throw new DocError(
      'read-only',
      `Version ${doc.version} documents are read-only here`,
    );
  return doc;
}

/** Applies edits that don't overlap. */
export function applyEdits(source: string, edits: Edit[]): string {
  let out = '';
  let at = 0;
  for (const e of [...edits].sort(
    (a, b) => a.start - b.start || a.end - b.end,
  )) {
    if (e.start < at || e.end < e.start || e.end > source.length)
      throw new DocError('invalid', 'Edits overlap or fall outside the source');
    out += source.slice(at, e.start) + e.text;
    at = e.end;
  }
  return out + source.slice(at);
}

// ---- Frontmatter ----

export interface Head {
  open: string;
  inner: string;
  close: string;
}

export function headOf(doc: Doc): Head | undefined {
  if (!doc.head) return undefined;
  const s = doc.source;
  const a = nextLine(s, lineEnd(s, 0));
  const b = lineStart(s, doc.head.end);
  return {
    open: s.slice(0, a),
    inner: s.slice(a, b),
    close: s.slice(b, doc.head.end),
  };
}

/** Sets frontmatter keys. `undefined` removes a key. */
export function setMeta(
  d: Doc | string,
  changes: Record<string, Json | undefined>,
): string {
  const doc = editable(d);
  const eol = eolOf(doc.source);
  const head = headOf(doc);
  if (!head) {
    const inner = patchYaml('', changes, eol);
    if (!inner) return doc.source;
    const bom = doc.source.startsWith('\uFEFF') ? '\uFEFF' : '';
    const rest = doc.source.slice(bom.length);
    return `${bom}---${eol}${inner}---${eol}${rest && !/^[\r\n]/u.test(rest) ? eol : ''}${rest}`;
  }
  try {
    readProps(head.inner);
  } catch {
    throw new DocError(
      'invalid',
      "The frontmatter can't be read, so it can't be changed",
    );
  }
  const inner = patchYaml(head.inner, changes, eol);
  const rest = doc.source.slice(doc.head!.end);
  if (!inner.trim()) return rest.replace(/^(?:\r\n|\r|\n)+/u, '');
  return head.open + inner + head.close + rest;
}

// ---- Sections ----

/** Replaces the content under a heading. */
export function replaceSection(
  d: Doc | string,
  id: string,
  content: string,
): string {
  const doc = editable(d);
  const s = sections(doc).find((x) => x.id === id);
  if (!s) throw new DocError('not-found', `There is no section ${id}`);
  const eol = eolOf(doc.source);
  const body = withEol(content.trim(), eol);
  const rest = doc.source.slice(s.end);
  return (
    doc.source.slice(0, s.bodyStart) +
    (body ? eol + eol + body : '') +
    eol +
    (rest ? eol + rest : '')
  );
}

// ---- Blocks ----

const NAME = /^[A-Za-z][\w-]*$/u;
const KEY = /^[\p{L}\p{N}_][\p{L}\p{N}_.:-]*$/u;
const SHORT_ID = /^[\w-]+$/u;

const inlineable = (k: string, v: Json): v is string =>
  typeof v === 'string' && KEY.test(k) && k !== 'id' && k !== '__proto__';

const attr = (k: string, v: string): string => `${k}="${quoteValue(v)}"`;
const idAttr = (id: string): string =>
  SHORT_ID.test(id) ? `#${id}` : attr('id', id);

function fence(props: Props, lang: 'yaml' | 'json' = 'yaml'): string {
  const body =
    lang === 'json'
      ? JSON.stringify(props, null, 2)
      : writeYaml(props).trimEnd();
  const longest = Math.max(
    2,
    ...[...body.matchAll(/`{3,}/gu)].map((m) => m[0].length),
  );
  const ticks = '`'.repeat(longest + 1);
  return `${ticks}${lang} props\n${body}\n${ticks}`;
}

const fenceLength = (body: string): number =>
  Math.max(
    3,
    ...[...body.matchAll(/^[ \t>]*(:{3,})/gmu)].map((m) => m[1]!.length + 1),
  );

function opener(colons: string, b: Block, attrs: string[]): string {
  return `${colons}${b.name}${b.label ? `[${writeLabel(b.label)}]` : ''}${attrs.length ? `{${attrs.join(' ')}}` : ''}`;
}

/** Writes a block as source. Text props go in attributes, others in a fence. */
export function writeBlock(b: Block, form?: 'inline'): string {
  if (!NAME.test(b.name))
    throw new DocError('invalid', `${b.name} is not a block name`);
  const attrs = b.id ? [idAttr(b.id)] : [];
  const data: Props = {};
  for (const [k, v] of Object.entries(b.props))
    if (inlineable(k, v)) attrs.push(attr(k, v));
    else put(data, k, v);
  const structured = Object.keys(data).length > 0;
  if (form === 'inline') {
    if (structured)
      throw new DocError('invalid', 'Inline blocks take only text props');
    return opener(':', b, attrs);
  }
  if (b.body === undefined && !structured) return opener('::', b, attrs);
  const body = (b.body ?? '').replace(/^(?:[ \t]*\r?\n)+/u, '').trimEnd();
  const colons = ':'.repeat(fenceLength(body));
  return [
    opener(colons, b, attrs),
    ...(structured ? [fence(data)] : []),
    ...(body ? [body] : []),
    colons,
  ].join('\n');
}

export interface BlockChange {
  /** `null` removes the id. */
  id?: string | null;
  label?: string | null;
  /** Props to set. `undefined` removes one. */
  props?: Record<string, Json | undefined>;
  body?: string;
}

const indent = (text: string, prefix: string, eol: string): string =>
  text
    .split(/\r\n|\r|\n/u)
    .map((l) => (l ? prefix + l : prefix.trimEnd()))
    .join(eol);

function find(
  doc: Doc,
  target: BlockNode | string,
): { node: BlockNode; layout: Layout } {
  const node = blocksOf(doc.children).find((n) =>
    typeof target === 'string'
      ? n.id === target
      : n === target || n.start === target.start,
  );
  const layout = node && layouts.get(node);
  if (!node || !layout)
    throw new DocError('not-found', 'There is no such block in this document');
  return { node, layout };
}

/** Lengthens the fences around a block that now needs `colons` of its own. */
function widen(doc: Doc, node: BlockNode, colons: number): Edit[] {
  if (colons < 3) return [];
  const src = doc.source;
  const edits: Edit[] = [];
  const around = blocksOf(doc.children)
    .filter(
      (b) =>
        b.form === 'container' && b.start < node.start && b.end >= node.end,
    )
    .reverse();
  let need = colons;
  for (const b of around) {
    const l = layouts.get(b);
    if (!l) continue;
    const open = /^:+/u.exec(src.slice(l.at, l.open))?.[0].length ?? 0;
    const close = /:+/u.exec(src.slice(l.close, b.end));
    need++;
    if (open >= need) need = open;
    else edits.push({ start: l.at, end: l.at, text: ':'.repeat(need - open) });
    if (close && close[0].length < need) {
      const at = l.close + close.index;
      edits.push({
        start: at,
        end: at,
        text: ':'.repeat(need - close[0].length),
      });
    }
  }
  return edits;
}

/** Edits to the attributes on a block's opening line. */
function attrEdits(o: Opener, set: Map<string, string | undefined>): Edit[] {
  const edits: Edit[] = [];
  const added: string[] = [];
  for (const [k, v] of set) {
    const had = o.attributes.filter((a) => a.key === k);
    const write = (a: Attribute | undefined): string =>
      k === 'id'
        ? idAttr(v!)
        : a?.quote === "'"
          ? `${k}='${quoteValue(v!).replace(/'/gu, '&#39;')}'`
          : attr(k, v!);
    if (!had.length) {
      if (v !== undefined) added.push(write(undefined));
      continue;
    }
    had.forEach((a, i) => {
      if (v !== undefined && i === had.length - 1)
        edits.push({ start: a.start, end: a.end, text: write(a) });
      else {
        const prev = o.attributes[o.attributes.indexOf(a) - 1];
        const next = o.attributes[o.attributes.indexOf(a) + 1];
        edits.push(
          prev
            ? { start: prev.end, end: a.end, text: '' }
            : { start: a.start, end: next ? next.start : a.end, text: '' },
        );
      }
    });
  }
  const removed = edits.filter((e) => !e.text).length;
  if (o.braces && removed === o.attributes.length && !added.length)
    return [{ ...o.braces, text: '' }];
  if (added.length) {
    const last = o.attributes.at(-1);
    if (!o.braces)
      edits.push({ start: o.end, end: o.end, text: `{${added.join(' ')}}` });
    else if (last)
      edits.push({
        start: last.end,
        end: last.end,
        text: ` ${added.join(' ')}`,
      });
    else edits.push({ ...o.braces, text: `{${added.join(' ')}}` });
  }
  return edits;
}

/**
 * Changes one block, found by node or id, and leaves the rest of the
 * document and the untouched parts of the block as written.
 */
export function updateBlock(
  d: Doc | string,
  target: BlockNode | string,
  change: BlockChange,
): string {
  const doc = editable(d);
  const { node, layout } = find(doc, target);
  if (node.broken)
    throw new DocError('invalid', `This ${node.name} block is broken`);
  if (layout.lenient)
    throw new DocError(
      'invalid',
      `This ${node.name} block has to be rewritten before it can be changed`,
    );
  const src = doc.source;
  const eol = eolOf(src);
  const o = openerAt(src, layout.at, layout.open);

  const want: Block = { ...toBlock(node), props: {} };
  for (const [k, v] of Object.entries(node.props)) put(want.props, k, v);
  if (change.id === null) delete want.id;
  else if (change.id !== undefined) want.id = change.id;
  if (change.label === null || change.label === '') delete want.label;
  else if (change.label !== undefined) want.label = change.label;
  if (change.body !== undefined) want.body = change.body;

  const inFence = layout.fence
    ? readProps(layout.fence.text, layout.fence.lang)
    : {};
  const onLine = new Map<string, string | undefined>();
  const toFence: Record<string, Json | undefined> = Object.create(
    null,
  ) as Record<string, Json | undefined>;
  if (want.id !== node.id) onLine.set('id', want.id);
  for (const [k, v] of Object.entries(change.props ?? {})) {
    if (equal(own(node.props, k), v)) continue;
    if (v === undefined) delete want.props[k];
    else put(want.props, k, v);
    const fenced = Object.hasOwn(inFence, k);
    const lined = Object.hasOwn(layout.attributes, k) && k !== 'id';
    if (v === undefined) {
      if (fenced) toFence[k] = undefined;
      if (lined) onLine.set(k, undefined);
    } else if (!fenced && inlineable(k, v)) onLine.set(k, v);
    else {
      toFence[k] = v;
      if (lined) onLine.set(k, undefined);
    }
  }
  const fenceChanged = Object.keys(toFence).length > 0;
  if (node.form === 'inline' && (fenceChanged || change.body !== undefined))
    throw new DocError('invalid', 'Inline blocks take only text props');

  const rewrite = (): string => {
    const written = writeBlock(
      want,
      node.form === 'inline' ? 'inline' : undefined,
    );
    const prefix =
      node.form === 'leaf'
        ? src
            .slice(lineStart(src, layout.at), layout.at)
            .replace(/[^>\s]/gu, ' ')
        : layout.prefix;
    const out = indent(written, prefix, eol);
    return applyEdits(src, [
      ...widen(doc, node, /^:+/u.exec(written)![0].length),
      {
        start: layout.at,
        end: node.end,
        text: out.slice(prefix.length),
      },
    ]);
  };
  if (node.form === 'leaf' && (fenceChanged || change.body !== undefined))
    return rewrite();

  const edits = attrEdits(o, onLine);
  if (want.label !== node.label) {
    const text = want.label ? `[${writeLabel(want.label)}]` : '';
    const at = layout.at + o.colons + node.name.length;
    edits.push(
      o.label
        ? { start: o.label.start - 1, end: o.label.end + 1, text }
        : { start: at, end: at, text },
    );
  }
  if (node.form === 'container') {
    const body = (change.body ?? '')
      .replace(/^(?:[ \t]*\r?\n)+/u, '')
      .trimEnd();
    if (fenceLength(body) > o.colons) return rewrite();
    let fresh = '';
    if (fenceChanged) {
      const next: Props = {};
      for (const [k, v] of Object.entries(inFence)) put(next, k, v);
      for (const [k, v] of Object.entries(toFence))
        if (v === undefined) delete next[k];
        else put(next, k, v);
      const f = layout.fence;
      if (!f) fresh += `${indent(fence(next), layout.prefix, eol)}${eol}`;
      else if (!Object.keys(next).length)
        edits.push({
          start: lineStart(src, f.start),
          end: layout.insert,
          text: '',
        });
      else {
        let text = fence(next, f.lang);
        if (f.lang === 'yaml') {
          const inner = patchYaml(f.text, { ...toFence }).trimEnd();
          const ticks = /^(`{3,}|~{3,})/u.exec(src.slice(f.start, f.end))?.[0];
          if (ticks && !inner.includes(ticks))
            text = `${ticks}yaml props\n${inner}\n${ticks}`;
        }
        edits.push({
          start: f.start,
          end: f.end,
          text: indent(text, layout.prefix, eol).slice(layout.prefix.length),
        });
      }
    }
    if (change.body !== undefined && body !== node.body) {
      const lines = body ? indent(body, layout.prefix, eol) + eol : '';
      if (layout.body) {
        const end = nextLine(src, lineEnd(src, layout.body.end));
        edits.push({
          start: lineStart(src, layout.body.start),
          end,
          text: lines,
        });
      } else fresh += lines;
    }
    if (fresh)
      edits.push({ start: layout.insert, end: layout.insert, text: fresh });
  }

  let out: string;
  try {
    out = applyEdits(src, edits);
  } catch {
    return rewrite();
  }
  // Trust the result only if it reads back as intended.
  const again = blocksOf(parse(out).children).find(
    (n) => n.start === node.start,
  );
  const same =
    again &&
    !again.broken &&
    again.id === want.id &&
    again.label === want.label &&
    isProps(again.props) &&
    equal(again.props, want.props) &&
    (change.body === undefined ||
      (again.body ?? '').replace(/\r\n/gu, '\n') ===
        change.body
          .replace(/^(?:[ \t]*\r?\n)+/u, '')
          .trimEnd()
          .replace(/\r\n/gu, '\n'));
  return same ? out : rewrite();
}
