// Reads a document into a tree of Markdown and blocks. Nothing in a
// document is ever run.
import { firstLine, own, put, readProps, type Props } from './json.js';
import { mask, maskedLists, regroup, regrouped } from './lenient.js';
import {
  addressAt,
  endOf,
  lineEnd,
  lineStart,
  nextLine,
  readMarkdown,
  stripPrefix,
  startOf,
  type Raw,
  type Span,
} from './markdown.js';
import { readState, type Variable } from './values.js';

/** The major version of the format this library reads and writes. */
export const VERSION = 1;

/** A named piece of content with props. */
export interface Block {
  name: string;
  id?: string;
  /** The text in `[...]` after the name. */
  label?: string;
  props: Props;
  /** The Markdown inside a container, without its props fence. */
  body?: string;
}

export type Form = 'inline' | 'leaf' | 'container';

export interface BlockNode extends Block, Span {
  type: 'block';
  form: Form;
  /** The parsed body. */
  children: Node[];
  /** True when the block's syntax or props can't be read. */
  broken?: true;
}

export type MarkdownType =
  | 'paragraph'
  | 'heading'
  | 'thematicBreak'
  | 'blockquote'
  | 'list'
  | 'listItem'
  | 'code'
  | 'html'
  | 'table'
  | 'tableRow'
  | 'tableCell'
  | 'definition'
  | 'footnoteDefinition'
  | 'text'
  | 'emphasis'
  | 'strong'
  | 'delete'
  | 'inlineCode'
  | 'break'
  | 'link'
  | 'image'
  | 'linkReference'
  | 'imageReference'
  | 'footnoteReference';

/** A CommonMark or GitHub Markdown node, named as in mdast. */
export interface MarkdownNode extends Span {
  type: MarkdownType;
  children?: Node[];
  value?: string;
  /** Heading level, 1 to 6. */
  depth?: number;
  url?: string;
  title?: string;
  alt?: string;
  lang?: string;
  meta?: string;
  ordered?: boolean;
  /** The first number of an ordered list. */
  first?: number;
  spread?: boolean;
  checked?: boolean;
  align?: ('left' | 'right' | 'center' | null)[];
  identifier?: string;
}

export type Node = MarkdownNode | BlockNode;

export type ProblemCode =
  | 'frontmatter'
  | 'version'
  | 'newer-version'
  | 'syntax'
  | 'unclosed'
  | 'props'
  | 'duplicate-id'
  | 'unknown-block'
  | 'form'
  | 'prop'
  | 'variable'
  | 'ref'
  | 'missing';

export interface Problem extends Span {
  code: ProblemCode;
  /** `error` means something won't work. `warning` is advice. */
  severity: 'error' | 'warning';
  message: string;
}

export interface Doc {
  source: string;
  /** The major version in `doc`, or 1. */
  version: number;
  /** True for a newer major version. Editing refuses such documents. */
  readOnly: boolean;
  /** All frontmatter, including keys this format doesn't define. */
  meta: Props;
  state: Record<string, Variable>;
  /** Where the frontmatter sits, with its fences. */
  head?: Span;
  children: Node[];
  /** Problems found while reading. `validate` finds the rest. */
  problems: Problem[];
}

/** Where the parts of a block sit. Kept beside the tree. */
export interface Layout {
  /** The first colon. */
  at: number;
  /** End of the opening line. */
  open: number;
  fence?: Span & { lang: 'yaml' | 'json'; text: string };
  /** The body in the source. */
  body?: Span;
  /** Where a body would go when there is none. */
  insert: number;
  /** Start of the closing fence's line. */
  close: number;
  /** What precedes each inner line, such as `> `. */
  prefix: string;
  attributes: Record<string, string>;
  /** Read only because parsing was lenient. */
  lenient?: true;
}

export interface ParseOptions {
  /**
   * Also reads two slips common in generated documents: unquoted lists
   * such as `options=["a", "b"]`, and `::When{...}` closed by `::`.
   * Offsets still point into the source as written.
   */
  lenient?: boolean;
}

/** How each document was read, so edits can read it the same way. */
export const readings = new WeakMap<Doc, ParseOptions>();

export const layouts = new WeakMap<BlockNode, Layout>();
export const addresses = new WeakMap<MarkdownNode, Span>();

export const isBlock = (n: Node): n is BlockNode => n.type === 'block';

export const sourceOf = (doc: Doc, span: Span): string =>
  doc.source.slice(span.start, span.end);

/** Visits every node in reading order. Return false to skip children. */
export function walk(
  nodes: Node[],
  visit: (n: Node, parent?: Node) => void | false,
  parent?: Node,
): void {
  for (const n of nodes) {
    if (visit(n, parent) !== false && n.children) walk(n.children, visit, n);
  }
}

/** Every block in reading order. */
export function blocksOf(nodes: Node[]): BlockNode[] {
  const out: BlockNode[] = [];
  walk(nodes, (n) => {
    if (isBlock(n)) out.push(n);
  });
  return out;
}

/** The plain text of a node. */
export function textOf(n: Node): string {
  if (isBlock(n))
    return n.form === 'inline'
      ? `{{${String(own(n.props, 'name') ?? '')}}}`
      : (n.label ?? n.children.map(textOf).join(' '));
  if (n.type === 'break') return ' ';
  if (n.type === 'image' || n.type === 'imageReference') return n.alt ?? '';
  return n.value ?? (n.children ?? []).map(textOf).join('');
}

/** The shared model of a block, without its place in a document. */
export function toBlock(n: Block): Block {
  return {
    name: n.name,
    ...(n.id !== undefined ? { id: n.id } : {}),
    ...(n.label !== undefined ? { label: n.label } : {}),
    props: n.props,
    ...(n.body !== undefined ? { body: n.body } : {}),
  };
}

// ---- Reading ----

const rawText = (n: Raw, text: string): string =>
  n.type === 'textDirective'
    ? text.slice(startOf(n), endOf(n))
    : (n.value ??
      n.alt ??
      (n.children ?? []).map((c) => rawText(c, text)).join(''));

const colonsAt = (text: string, at: number): number => {
  let i = at;
  while (text[i] === ':') i++;
  return i - at;
};

/** The start of a container's closing fence, or -1 when it has none. */
function closerOf(n: Raw, text: string): number {
  const start = startOf(n);
  const end = endOf(n);
  const line = lineStart(text, end);
  if (line <= start) return -1;
  const last = n.children?.at(-1);
  if (last && endOf(last) > line) return -1;
  const m = /^([ \t>]*)(:{3,})[ \t]*$/u.exec(text.slice(line, end));
  return m && m[2]!.length >= colonsAt(text, start) ? line + m[1]!.length : -1;
}

/** Strips what an enclosing quote or list puts before each line. */
function prefixOf(text: string, start: number): string {
  return text.slice(lineStart(text, start), start).replace(/[^>\s]/gu, ' ');
}

const isFence = (n: Raw | undefined): n is Raw =>
  n?.type === 'code' &&
  (n.lang === 'yaml' || n.lang === 'json') &&
  n.meta?.trim() === 'props';

const LOOSE = /^:{2,}[A-Za-z][\w-]*(?:\[|\{)/u;

interface Reader {
  text: string;
  problems: Problem[];
  ids: Set<string>;
}

function problem(
  r: Reader,
  code: ProblemCode,
  message: string,
  span: Span,
  severity: Problem['severity'] = 'error',
): void {
  r.problems.push({
    code,
    severity,
    message,
    start: span.start,
    end: span.end,
  });
}

function attributesOf(n: Raw): {
  id?: string;
  props: Props;
  attributes: Record<string, string>;
} {
  const props: Props = {};
  const attributes: Record<string, string> = {};
  let id: string | undefined;
  for (const [k, v] of Object.entries(n.attributes ?? {})) {
    put(attributes, k, v ?? '');
    if (k === 'id') id = v || undefined;
    else put(props, k, v ?? '');
  }
  return { id, props, attributes };
}

function noteId(r: Reader, b: BlockNode): void {
  if (b.id === undefined) return;
  if (r.ids.has(b.id))
    problem(r, 'duplicate-id', `Another block already has the id ${b.id}`, b);
  r.ids.add(b.id);
}

function block(r: Reader, n: Raw, form: Form): BlockNode {
  const { text } = r;
  const start = startOf(n);
  const end = endOf(n);
  const name = n.name ?? '';
  const { id, props, attributes } = attributesOf(n);
  let kids = n.children ?? [];
  let label = '';
  if (form !== 'container') {
    label = kids.map((c) => rawText(c, text)).join('');
    kids = [];
  } else if (kids[0]?.data?.directiveLabel) {
    label = rawText(kids[0], text);
    kids = kids.slice(1);
  }
  const b: BlockNode = {
    type: 'block',
    form,
    name,
    props,
    children: [],
    start,
    end,
  };
  if (id !== undefined) b.id = id;
  if (label) b.label = label;
  const open = form === 'container' ? lineEnd(text, start) : end;
  const layout: Layout = {
    at: start,
    open,
    insert: end,
    close: end,
    prefix: '',
    attributes,
  };
  layouts.set(b, layout);
  for (const [k, v] of maskedLists(text, start, open, attributes)) {
    put(props, k, v);
    layout.lenient = true;
  }
  if (regrouped.has(n)) layout.lenient = true;
  noteId(r, b);
  if (form !== 'container') return b;

  const close = regrouped.get(n) ?? closerOf(n, text);
  layout.close = regrouped.has(n) ? close : lineStart(text, close);
  layout.prefix = prefixOf(text, start);
  layout.insert = nextLine(text, open);
  if (isFence(kids[0])) {
    const f = kids[0];
    const lang = f.lang as 'yaml' | 'json';
    layout.fence = {
      start: startOf(f),
      end: endOf(f),
      lang,
      text: f.value ?? '',
    };
    layout.insert = Math.min(nextLine(text, endOf(f)), layout.close);
    kids = kids.slice(1);
    try {
      for (const [k, v] of Object.entries(readProps(f.value ?? '', lang)))
        put(props, k, v);
    } catch (e) {
      b.broken = true;
      problem(
        r,
        'props',
        `The props of ${name} can't be read: ${firstLine(e)}`,
        layout.fence,
      );
    }
  }
  b.body = '';
  if (kids.length) {
    const first = startOf(kids[0]!);
    const line = lineStart(text, first);
    // Indentation beyond the container's own belongs to the body.
    const from = layout.prefix
      ? Math.max(line, Math.min(first, line + layout.prefix.length))
      : line;
    const to = endOf(kids.at(-1)!);
    layout.body = { start: from, end: to };
    b.body = stripPrefix(text.slice(from, to), layout.prefix);
  }
  b.children = convert(r, kids);
  return b;
}

function orphan(r: Reader, n: Raw): BlockNode {
  const start = startOf(n);
  const end =
    start + r.text.slice(start, lineEnd(r.text, start)).trimEnd().length;
  const { id, props, attributes } = attributesOf(n);
  const b: BlockNode = {
    type: 'block',
    form: 'container',
    name: n.name ?? '',
    props,
    body: '',
    children: [],
    broken: true,
    start,
    end,
  };
  if (id !== undefined) b.id = id;
  const first = n.children?.[0];
  const label = first?.data?.directiveLabel ? rawText(first, r.text) : '';
  if (label) b.label = label;
  layouts.set(b, {
    at: start,
    open: end,
    insert: end,
    close: end,
    prefix: '',
    attributes,
  });
  problem(
    r,
    'unclosed',
    `${b.name} has no closing ${':'.repeat(colonsAt(r.text, start))}`,
    b,
  );
  return b;
}

const FIELDS = [
  'value',
  'depth',
  'url',
  'title',
  'alt',
  'lang',
  'meta',
  'checked',
  'identifier',
] as const;

function convert(r: Reader, list: Raw[]): Node[] {
  const out: Node[] = [];
  for (const n of list) {
    const start = startOf(n);
    const end = endOf(n);
    switch (n.type) {
      case 'yaml':
        continue;
      case 'leafDirective':
        out.push(block(r, n, 'leaf'));
        continue;
      case 'containerDirective':
        if (regrouped.has(n) || closerOf(n, r.text) >= 0)
          out.push(block(r, n, 'container'));
        else {
          // An unclosed container must not swallow what follows it.
          out.push(orphan(r, n));
          const kids = n.children ?? [];
          out.push(
            ...convert(r, kids[0]?.data?.directiveLabel ? kids.slice(1) : kids),
          );
        }
        continue;
      case 'textDirective': {
        if (n.name === 'var' && n.attributes && 'name' in n.attributes) {
          out.push(block(r, n, 'inline'));
          continue;
        }
        // Other inline directives are ordinary text, as in `10:30`.
        append(out, { type: 'text', value: rawText(n, r.text), start, end });
        continue;
      }
    }
    if (n.type === 'paragraph') {
      const src = r.text.slice(start, end);
      if (src.includes('::'))
        for (const m of src.matchAll(/(^|[\r\n])[ \t>]*(:{2,}[^\r\n]*)/gu)) {
          const line = m[2]!;
          if (!LOOSE.test(line)) continue;
          const at = start + m.index + m[0].length - line.length;
          problem(
            r,
            'syntax',
            `${/^:+[\w-]+/u.exec(line)![0]} isn't a well-formed block. Put it on its own line and quote each value.`,
            { start: at, end: at + line.length },
          );
        }
    }
    const node: MarkdownNode = { type: n.type as MarkdownType, start, end };
    for (const k of FIELDS) {
      const v = n[k];
      if (v !== null && v !== undefined)
        (node as unknown as Record<string, unknown>)[k] = v;
    }
    if (n.type === 'list') {
      node.ordered = Boolean(n.ordered);
      if (n.ordered) node.first = n.start ?? 1;
      node.spread = Boolean(n.spread);
    }
    if (n.type === 'table')
      node.align = (n.align ?? []) as MarkdownNode['align'];
    if (n.type === 'link' || n.type === 'image' || n.type === 'definition') {
      const at = addressAt(n, r.text);
      if (at) addresses.set(node, at);
    }
    if (n.children) node.children = convert(r, n.children);
    append(out, node);
  }
  return out;
}

function append(out: Node[], n: Node): void {
  const prev = out.at(-1);
  if (n.type === 'text' && prev?.type === 'text') {
    prev.value! += n.value!;
    prev.end = n.end;
  } else out.push(n);
}

/** Reads a document. It never throws on bad content. */
export function parse(source: string, options: ParseOptions = {}): Doc {
  const seen = options.lenient ? mask(source) : source;
  let top = read(seen);
  if (options.lenient && source.includes('::')) top = regroup(top, seen, read);
  const r: Reader = { text: source, problems: [], ids: new Set() };

  const doc: Doc = {
    source,
    version: VERSION,
    readOnly: false,
    meta: {},
    state: {},
    children: [],
    problems: r.problems,
  };
  if (options.lenient) readings.set(doc, options);
  if (top[0]?.type === 'yaml') {
    const head = { start: 0, end: endOf(top[0]) };
    doc.head = head;
    try {
      doc.meta = readProps(top[0].value ?? '');
    } catch (e) {
      problem(
        r,
        'frontmatter',
        `The frontmatter can't be read: ${firstLine(e)}`,
        head,
      );
    }
    const v = own(doc.meta, 'doc');
    if (v !== undefined) {
      if (typeof v === 'number' && Number.isInteger(v) && v >= 1) {
        doc.version = v;
        if (v > VERSION) {
          doc.readOnly = true;
          problem(
            r,
            'newer-version',
            `This document uses version ${v} of the format and opens read-only`,
            head,
            'warning',
          );
        }
      } else
        problem(r, 'version', 'doc must be a whole number, 1 or more', head);
    }
    doc.state = readState(own(doc.meta, 'state'), (m) =>
      problem(r, 'frontmatter', m, head),
    );
  }
  doc.children = convert(r, top);
  for (const n of doc.children) {
    const line = lineStart(source, n.start);
    if (!source.slice(line, n.start).trim()) n.start = line;
  }
  r.problems.sort((a, b) => a.start - b.start);
  return doc;
}

const MAX_NESTING = 100;

function read(text: string): Raw[] {
  try {
    // The Markdown parser skips a byte order mark, which would shift offsets.
    const skip = text.startsWith('\uFEFF') ? 1 : 0;
    const top = readMarkdown(skip ? text.slice(1) : text);
    const settle = (n: Raw, depth: number): void => {
      if (depth > MAX_NESTING) throw new Error('nested too deeply');
      if (skip && n.position) {
        n.position.start.offset! += skip;
        n.position.end.offset! += skip;
      }
      for (const c of n.children ?? []) settle(c, depth + 1);
    };
    for (const n of top) settle(n, 0);
    return top;
  } catch {
    // Nesting too deep to handle: keep the text whole.
    return [
      {
        type: 'paragraph',
        position: { start: { offset: 0 }, end: { offset: text.length } },
        children: [
          {
            type: 'text',
            value: text,
            position: { start: { offset: 0 }, end: { offset: text.length } },
          },
        ],
      },
    ];
  }
}
