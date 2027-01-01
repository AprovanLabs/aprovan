// Turns a document into ordinary Markdown with no directives.
import { boundBy, docAnswers, optionOf, showValue } from './answers.js';
import type { Value } from './answer.js';
import {
  CONTROLS,
  defOf,
  holds,
  eachItems,
  figuresOf,
  isShown,
  propsOf,
  tableOf,
  type BlockDefs,
} from './blocks.js';
import { asDoc } from './edit.js';
import { EXTRA_PLAIN } from './typed/extra.js';
import { isMedia, kindOf } from './files.js';
import { own, type Json, type Props } from './json.js';
import { lineEnd, lineStart, nextLine, stripPrefix } from './markdown.js';
import {
  addresses,
  isBlock,
  layouts,
  type Block,
  type BlockNode,
  type Doc,
  type Node,
} from './parse.js';
import { encodePath, resolveRef, splitRef } from './refs.js';
import { boundRef, isFileRecord, refBinding } from './sources.js';
import {
  defaults,
  format,
  isKnown,
  lookup,
  namedBy,
  placeholders,
  toText,
} from './values.js';

export interface PlainOptions {
  /** Values that replace the defaults in `state`. */
  values?: Props;
  /** References that queries returned, which `$item.ref` may name. */
  refs?: Iterable<string>;
  /**
   * Markdown to put in place of an embedded file, given its reference.
   * Undefined leaves the usual link.
   */
  embed?: (ref: string) => string | undefined;
  blocks?: BlockDefs;
  /** Markdown for a host's block. `body` is its content, already plain. */
  fallback?: (block: Block, props: Props, body: string) => string | undefined;
}

const escape = (s: string): string =>
  s.replace(/\s*[\r\n]+\s*/gu, ' ').replace(/[\\`*_[\]<>|~]/gu, '\\$&');

/** Keeps a line of an answer from opening a heading, list, or rule. */
const prose = (s: string): string =>
  escape(s.trim())
    .replace(/^([#+=-])/u, '\\$1')
    .replace(/^(\d+)([.)])/u, '$1\\$2');

const cell = (v: Json | undefined): string =>
  escape(
    Array.isArray(v) && v.every((x) => x === null || typeof x !== 'object')
      ? v.map(toText).join(', ')
      : format(v),
  );

export function plainTable(
  columns: string[],
  rows: Json[][],
  links: ({ col: number; to: string } | undefined)[] = [],
): string {
  const width = Math.max(columns.length, ...rows.map((r) => r.length));
  if (!rows.length || !width) return '';
  const line = (r: string[]): string =>
    `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
  return [
    line(columns.map(escape)),
    line(Array<string>(width).fill('---')),
    ...rows.map((r, i) =>
      line(
        r.map((v, j) =>
          links[i]?.col === j ? `[${cell(v)}](${links[i]!.to})` : cell(v),
        ),
      ),
    ),
  ].join('\n');
}

const quote = (s: string): string =>
  s
    .split('\n')
    .map((l) => (l ? `> ${l}` : '>'))
    .join('\n');

const address = (ref: string): string => encodePath(splitRef(ref).path);

function code(s: string): string {
  const n = Math.max(2, ...[...s.matchAll(/`{3,}/gu)].map((m) => m[0].length));
  const f = '`'.repeat(n + 1);
  return `${f}\n${s}\n${f}`;
}

/** The document as Markdown any reader can show. */
export function toPlain(d: Doc | string, options: PlainOptions = {}): string {
  const doc = asDoc(d);
  const src = doc.source;
  const values: Props = { ...defaults(doc.state), ...options.values };
  const saved = new Map(docAnswers(doc).map((a) => [a.name, a]));
  const refs = options.refs && new Set(options.refs);

  /** Source between two offsets with the nodes inside made plain. */
  const range = (
    nodes: Node[],
    start: number,
    end: number,
    scope: Props,
    inEach: boolean,
  ): string => {
    let out = '';
    let at = start;
    for (const n of nodes) {
      if (isBlock(n) && n.form !== 'inline') {
        const l = layouts.get(n)!;
        const text = block(n, scope, inEach);
        const line = lineStart(src, l.at);
        const before = src.slice(line, l.at);
        const prefix = before.replace(/[^>\s]/gu, ' ');
        if (!text && line >= at && !before.replace(/[>\s]/gu, '')) {
          // Drop the whole line, and one blank line after it.
          out += src.slice(at, line);
          at = nextLine(src, lineEnd(src, n.end));
          const blank = nextLine(src, lineEnd(src, at));
          if (
            blank > at &&
            !src.slice(at, blank).replace(/[>\s]/gu, '') &&
            (!out || /(?:^|\n)[ \t>]*\r?\n$/u.test(out))
          )
            at = blank;
          continue;
        }
        out +=
          src.slice(at, l.at) +
          text
            .split('\n')
            .map((x, i) => (i ? (x ? prefix + x : prefix.trimEnd()) : x))
            .join('\n');
        at = n.end;
        continue;
      }
      out += src.slice(at, n.start) + inline(n, scope, inEach);
      at = n.end;
    }
    return out + src.slice(at, end);
  };

  const inline = (n: Node, scope: Props, inEach: boolean): string => {
    const raw = src.slice(n.start, n.end);
    if (isBlock(n))
      return escape(
        format(
          lookup(scope, namedBy(own(n.props, 'name')) ?? ''),
          own(n.props, 'format'),
        ),
      );
    if (n.type === 'text') {
      let out = '';
      let at = 0;
      for (const p of placeholders(raw)) {
        if (!isKnown(scope, p.path)) continue;
        out += raw.slice(at, p.start) + escape(format(lookup(scope, p.path)));
        at = p.end;
      }
      return out + raw.slice(at);
    }
    if (
      (n.type === 'link' || n.type === 'image') &&
      refs &&
      refBinding(n.url)
    ) {
      const at = addresses.get(n);
      const ref = boundRef(n.url, scope, refs);
      const inner = range(
        n.children ?? [],
        n.start,
        at?.start ?? n.end,
        scope,
        inEach,
      );
      if (!ref)
        return n.type === 'image'
          ? escape(n.alt ?? '')
          : inner.replace(/^\[|\]\($/gu, '');
      return at ? inner + address(ref) + src.slice(at.end, n.end) : raw;
    }
    if (n.type === 'link' && !raw.startsWith('[')) return raw;
    return n.children ? range(n.children, n.start, n.end, scope, inEach) : raw;
  };

  const bodyOf = (n: BlockNode, scope: Props, inEach: boolean): string => {
    const l = layouts.get(n)!;
    if (!l.body) return '';
    return stripPrefix(
      range(n.children, l.body.start, l.body.end, scope, inEach).replace(
        /\r\n?/gu,
        '\n',
      ),
      l.prefix,
    ).replace(/\s+$/u, '');
  };

  const block = (n: BlockNode, scope: Props, inEach: boolean): string => {
    const l = layouts.get(n)!;
    if (n.broken)
      return n.body ? bodyOf(n, scope, inEach) : code(src.slice(l.at, n.end));
    const def = defOf(n.name, options.blocks);
    const p = propsOf(n, scope, options.blocks, refs);
    const get = (k: string): string => escape(toText(own(p, k)));
    const label = escape(n.label ?? '');
    switch (n.name) {
      case 'When':
        return isShown(n, scope) ? bodyOf(n, scope, inEach) : '';
      case 'Each': {
        if (inEach) return '';
        // Repeated list items form one tight list.
        const only = n.children.length === 1 ? n.children[0] : undefined;
        const tight = only?.type === 'list' && !only.spread;
        return eachItems(n, scope)
          .map((item) => bodyOf(n, { ...scope, item }, true))
          .filter(Boolean)
          .join(tight ? '\n' : '\n\n');
      }
      case 'notes':
        return '';
      case 'var':
        return escape(
          format(
            lookup(scope, namedBy(own(p, 'name')) ?? ''),
            own(p, 'format'),
          ),
        );
    }
    if (Object.hasOwn(CONTROLS, n.name)) {
      const a = saved.get(boundBy(n) ?? '');
      if (!a) return '';
      const now = (own(values, a.name) ?? null) as Value | null;
      if (n.name === 'Option') {
        const o = optionOf(n);
        const chosen = now !== null && holds(now, o);
        const known = a.options?.find((x) => x.value === o);
        const labels = own(doc.state, a.name)?.labels;
        const given = toText(own(p, 'label')).trim() || (n.label ?? '').trim();
        const shown = (labels && own(labels, o)) || given || known?.label || o;
        return `- [${chosen ? 'x' : ' '}] ${escape(shown)}`;
      }
      const head = `**${escape(a.label)}${/[?:]$/u.test(a.label) ? '' : ':'}**`;
      const text = showValue(a, now);
      if (!/[\r\n]/u.test(text.trim())) return `${head} ${escape(text)}`;
      const parts = text
        .trim()
        .split(/\r\n?|\n/u)
        .map(prose)
        .join('\n')
        .replace(/\n{3,}/gu, '\n\n');
      return `${head}\n\n${quote(parts)}`;
    }
    const body = bodyOf(n, scope, inEach);
    switch (n.name) {
      case 'Callout': {
        const title = get('title') || (body ? label : '');
        const badge = get('badge');
        const head = [title && `**${title}**`, badge && `(${badge})`]
          .filter(Boolean)
          .join(' ');
        const all = [head, body || label].filter(Boolean).join('\n\n');
        return all ? quote(all) : '';
      }
      case 'Embed': {
        const of = toText(own(p, 'of')).trim();
        const inlined = of ? options.embed?.(of) : undefined;
        if (inlined !== undefined) return inlined.trim();
        if (body) return body;
        const t = resolveRef('', of);
        if (
          t.type === 'external' ||
          (t.type === 'invalid' && t.reason !== 'outside')
        )
          return label;
        const path = splitRef(of).path;
        const url = of.replace(
          /[ ()<>]/gu,
          (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
        );
        return `${isMedia(kindOf(path)) ? '!' : ''}[${label || escape(of)}](${url})`;
      }
      case 'Metrics':
      case 'Bars': {
        if (body) return body;
        const unit = n.name === 'Bars' ? get('unit') : '';
        return figuresOf(p)
          .map((e) => {
            const name = escape(toText(own(e, 'label')));
            const note = escape(toText(own(e, 'note')));
            return `- ${name ? `${name}: ` : ''}**${cell(own(e, 'value'))}${unit}**${note ? ` (${note})` : ''}`;
          })
          .join('\n');
      }
      case 'Table': {
        if (body) return body;
        const t = tableOf(p);
        const col = t.columns.indexOf('title');
        const data = own(p, 'data');
        if (!refs || col < 0 || !Array.isArray(data))
          return plainTable(t.columns, t.rows);
        return plainTable(
          t.columns,
          t.rows,
          t.rows.map((_, i) => {
            const r = data[i];
            return isFileRecord(r) && refs.has(r['ref'] as string)
              ? { col, to: address(r['ref'] as string) }
              : undefined;
          }),
        );
      }
    }
    const custom =
      (def ? options.fallback?.(n, p, body) : undefined) ??
      own(EXTRA_PLAIN, n.name)?.(n, p, body);
    return (custom ?? (body || label)).trim();
  };

  const start = doc.head ? doc.head.end : src.startsWith('\uFEFF') ? 1 : 0;
  let out = range(doc.children, start, src.length, values, false)
    .replace(/\r\n?/gu, '\n')
    .replace(/^(?:[ \t]*\n)+/u, '')
    .trimEnd();
  const title = toText(own(doc.meta, 'title')).trim();
  const first = doc.children[0];
  if (title && !(first?.type === 'heading' && first.depth === 1))
    out = `# ${escape(title)}${out ? `\n\n${out}` : ''}`;
  return out ? `${out}\n` : '';
}
