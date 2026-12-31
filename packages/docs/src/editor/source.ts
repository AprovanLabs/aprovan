// Converts Markdown to editor content and back. Blocks nobody touched keep
// their exact source, and blocks the editor cannot reproduce stay intact.
import type { JSONContent } from '@tiptap/core';
import { fromMarkdown } from 'mdast-util-from-markdown';
import { frontmatterFromMarkdown } from 'mdast-util-frontmatter';
import { gfmFromMarkdown, gfmToMarkdown } from 'mdast-util-gfm';
import { toMarkdown } from 'mdast-util-to-markdown';
import { frontmatter } from 'micromark-extension-frontmatter';
import { gfm } from 'micromark-extension-gfm';
import { mask, regroup } from '../lenient.js';
import { readMarkdown, type Raw as Md } from '../markdown.js';
import { readings, type Doc } from '../parse.js';
import { hiddenIn, type Hide } from '../view/outline.js';

type Mark = NonNullable<JSONContent['marks']>[number];

/** How the host reads documents. */
export interface Reading {
  read: (source: string) => Doc;
  hide?: Hide;
}

const plainOptions = {
  extensions: [gfm(), frontmatter(['yaml'])],
  mdastExtensions: [gfmFromMarkdown(), frontmatterFromMarkdown(['yaml'])],
};
const writing = {
  bullet: '-',
  emphasis: '*',
  strong: '*',
  fence: '`',
  rule: '-',
  listItemIndent: 'one',
  incrementListMarker: true,
  resourceLink: false,
  extensions: [gfmToMarkdown()],
  handlers: {
    // A soft line break stays a soft line break.
    break: (node: Md & { soft?: boolean }) => (node.soft ? '\n' : '\\\n'),
  },
} as never;

const parse = (text: string): Md[] =>
  (fromMarkdown(text, plainOptions) as unknown as Md).children ?? [];

/** The parser's tree, read as leniently as the host reads. */
function tree(text: string, how?: Reading): Md[] {
  if (!how || !text.includes('::') || !readings.get(how.read(text))?.lenient)
    return readMarkdown(text);
  const seen = mask(text);
  return regroup(readMarkdown(seen), seen, readMarkdown);
}

const isDirective = (n: Md): boolean =>
  n.type === 'leafDirective' ||
  n.type === 'containerDirective' ||
  (n.type === 'textDirective' &&
    (/^[A-Z]\w*$/u.test(n.name ?? '') || n.name === 'var'));
const from = (n: Md): number => n.position!.start.offset!;
const to = (n: Md): number => n.position!.end.offset!;

class Unsupported extends Error {}
const no = (): never => {
  throw new Unsupported();
};

/** Links the editor may hold: web, mail, and references inside the app. */
export const safeLink = (url: string): boolean =>
  Boolean(url) &&
  (/^(https?:|mailto:)/iu.test(url) ||
    (!/^[a-z][\w+.-]*:/iu.test(url.replace(/[\s\p{Cc}]/gu, '')) &&
      !url.startsWith('//')));

const MARKS: Record<string, string> = {
  strong: 'bold',
  emphasis: 'italic',
  delete: 'strike',
};
const WRAP: Record<string, string> = {
  link: 'link',
  bold: 'strong',
  italic: 'emphasis',
  strike: 'delete',
};
const ORDER = ['link', 'bold', 'italic', 'strike'];

// ---- Markdown to editor ----

const node = (
  type: string,
  content?: JSONContent[],
  attrs?: Record<string, unknown>,
): JSONContent => ({
  type,
  ...(attrs ? { attrs } : {}),
  ...(content?.length ? { content } : {}),
});

function inline(list: Md[] = [], marks: Mark[] = []): JSONContent[] {
  const withMarks = (n: JSONContent, m = marks): JSONContent =>
    m.length ? { ...n, marks: m } : n;
  return list.flatMap((n): JSONContent[] => {
    switch (n.type) {
      case 'text':
        // The renderer shows inline HTML as text.
        // falls through: the renderer shows inline HTML as text.
        return (n.value ?? '')
          .split(/\r?\n/u)
          .flatMap((part, i) => [
            ...(i
              ? [withMarks(node('hardBreak', undefined, { soft: true }))]
              : []),
            ...(part ? [withMarks({ type: 'text', text: part })] : []),
          ]);
      case 'break':
        return [withMarks(node('hardBreak', undefined, { soft: false }))];
      case 'inlineCode':
        return n.value
          ? [
              withMarks({ type: 'text', text: n.value }, [
                ...marks,
                { type: 'code' },
              ]),
            ]
          : [];
      case 'link':
        if (!safeLink(n.url ?? '') || !n.children?.length) no();
        return inline(n.children, [
          ...marks,
          { type: 'link', attrs: { href: n.url, title: n.title ?? null } },
        ]);
      default: {
        const mark = MARKS[n.type];
        if (!mark || marks.some((m) => m.type === mark)) no();
        return inline(n.children, [...marks, { type: mark }]);
      }
    }
  });
}

function blocks(list: Md[] = []): JSONContent[] {
  return list.map(block);
}

function block(n: Md): JSONContent {
  switch (n.type) {
    case 'paragraph':
      return node('paragraph', inline(n.children));
    case 'heading':
      return node('heading', inline(n.children), { level: n.depth });
    case 'blockquote':
      if (!n.children?.length) no();
      return node('blockquote', blocks(n.children));
    case 'thematicBreak':
      return node('horizontalRule');
    case 'code':
      if (n.meta) no();
      return node(
        'codeBlock',
        n.value ? [{ type: 'text', text: n.value }] : [],
        { language: n.lang ?? null },
      );
    case 'list': {
      const items = n.children ?? [];
      const tasks = items.filter((i) => typeof i.checked === 'boolean').length;
      if (tasks && (tasks !== items.length || n.ordered)) no();
      const spread = Boolean(n.spread);
      const content = items.map((i) => {
        const inner = blocks(i.children);
        if (inner[0]?.type !== 'paragraph') no();
        return tasks
          ? node('taskItem', inner, { checked: Boolean(i.checked) })
          : node('listItem', inner);
      });
      if (tasks) return node('taskList', content, { spread });
      return n.ordered
        ? node('orderedList', content, { start: n.start ?? 1, spread })
        : node('bulletList', content, { spread });
    }
    case 'table': {
      const rows = n.children ?? [];
      const width = rows[0]?.children?.length ?? 0;
      if (!width) no();
      return node(
        'table',
        rows.map((r, y) => {
          const cells = r.children ?? [];
          if (cells.length > width) no();
          return node(
            'tableRow',
            Array.from({ length: width }, (_, x) =>
              node(
                y ? 'tableCell' : 'tableHeader',
                [node('paragraph', inline(cells[x]?.children))],
                {
                  align: n.align?.[x] ?? null,
                },
              ),
            ),
          );
        }),
      );
    }
    default:
      return no();
  }
}

// ---- Editor to Markdown ----

const markOf = (n: JSONContent, type: string): Mark | undefined =>
  n.marks?.find((m) => m.type === type);
const sameMark = (a?: Mark, b?: Mark): boolean =>
  Boolean(a && b) &&
  (a!.type !== 'link' ||
    (a!.attrs?.href === b!.attrs?.href && a!.attrs?.title === b!.attrs?.title));

function phrasing(list: JSONContent[], depth = 0): Md[] {
  const out: Md[] = [];
  if (depth === ORDER.length) {
    for (const n of list) {
      if (n.type === 'hardBreak')
        out.push({ type: 'break', soft: Boolean(n.attrs?.soft) } as Md);
      else if (n.type === 'text' && n.text) {
        const type = markOf(n, 'code') ? 'inlineCode' : 'text';
        const prev = out.at(-1);
        if (prev?.type === type) prev.value += n.text;
        else out.push({ type, value: n.text });
      }
    }
    return out;
  }
  const type = ORDER[depth];
  for (let i = 0; i < list.length; ) {
    const mark = markOf(list[i], type);
    let j = i + 1;
    while (
      j < list.length &&
      (mark ? sameMark(mark, markOf(list[j], type)) : !markOf(list[j], type))
    )
      j++;
    const inner = phrasing(list.slice(i, j), depth + 1);
    if (!mark) out.push(...inner);
    else if (type === 'link')
      out.push({
        type: 'link',
        url: String(mark.attrs?.href ?? ''),
        title: mark.attrs?.title ?? null,
        children: inner,
      });
    else out.push(...wrap(WRAP[type], inner));
    i = j;
  }
  return out;
}

/** Emphasis cannot open or close on a space, so spaces move outside. */
function wrap(type: string, inner: Md[]): Md[] {
  const kids = inner.map((k) => ({ ...k }));
  let lead = '';
  let tail = '';
  const a = kids[0];
  if (a?.type === 'text') {
    lead = /^\s*/u.exec(a.value!)![0];
    a.value = a.value!.slice(lead.length);
  }
  const b = kids.at(-1);
  if (b?.type === 'text') {
    tail = /\s*$/u.exec(b.value!)![0];
    b.value = b.value!.slice(0, b.value!.length - tail.length);
  }
  const kept = kids.filter((k) => k.type !== 'text' || k.value);
  if (!kept.length) return lead ? [{ type: 'text', value: lead }] : [];
  return [
    ...(lead ? [{ type: 'text', value: lead }] : []),
    { type, children: kept },
    ...(tail ? [{ type: 'text', value: tail }] : []),
  ];
}

const text = (n: JSONContent): string =>
  (n.content ?? []).map((c) => c.text ?? '').join('');

function flow(list: JSONContent[] = []): Md[] {
  return list.flatMap((n) => {
    const m = back(n);
    return m ? [m] : [];
  });
}

function back(n: JSONContent): Md | null {
  const a = n.attrs ?? {};
  switch (n.type) {
    case 'paragraph': {
      const kids = phrasing(n.content ?? []);
      while (kids.at(-1)?.type === 'break') kids.pop();
      while (kids[0]?.type === 'break') kids.shift();
      return kids.length ? { type: 'paragraph', children: kids } : null;
    }
    case 'heading':
      return {
        type: 'heading',
        depth: a.level ?? 1,
        children: phrasing(
          (n.content ?? []).map((c) =>
            c.type === 'hardBreak' ? { type: 'text', text: ' ' } : c,
          ),
        ),
      };
    case 'blockquote':
      return { type: 'blockquote', children: flow(n.content) };
    case 'horizontalRule':
      return { type: 'thematicBreak' };
    case 'codeBlock':
      return {
        type: 'code',
        lang: a.language || null,
        meta: null,
        value: text(n),
      };
    case 'bulletList':
    case 'orderedList':
    case 'taskList': {
      const ordered = n.type === 'orderedList';
      return {
        type: 'list',
        ordered,
        start: ordered ? (a.start ?? 1) : null,
        spread: Boolean(a.spread),
        children: (n.content ?? []).map((i) => ({
          type: 'listItem',
          spread: false,
          checked: n.type === 'taskList' ? Boolean(i.attrs?.checked) : null,
          children: flow(i.content),
        })),
      };
    }
    case 'table': {
      const rows = n.content ?? [];
      return {
        type: 'table',
        align: (rows[0]?.content ?? []).map((c) => c.attrs?.align ?? null),
        children: rows.map((r) => ({
          type: 'tableRow',
          children: (r.content ?? []).map((c) => ({
            type: 'tableCell',
            children: phrasing(
              (c.content ?? []).flatMap((p, i) => [
                ...(i ? [{ type: 'text', text: ' ' }] : []),
                ...flat(p).map((x) =>
                  x.type === 'hardBreak' ? { type: 'text', text: ' ' } : x,
                ),
              ]),
            ),
          })),
        })),
      };
    }
    default:
      return null;
  }
}

const flat = (n: JSONContent): JSONContent[] =>
  n.type === 'text' || n.type === 'hardBreak'
    ? [n]
    : (n.content ?? []).flatMap(flat);

export function stringify(n: JSONContent): string {
  if (n.type === 'raw') return String(n.attrs?.source ?? '');
  if (n.type === 'callout') {
    const head = String(n.attrs?.head ?? ':::Callout');
    const inner = (n.content ?? []).map(stringify).filter(Boolean).join('\n\n');
    return `${head}\n${inner ? `${inner}\n` : ''}${/^:+/u.exec(head)![0]}`;
  }
  const m = back(n);
  return m
    ? toMarkdown({ type: 'root', children: [m] } as never, writing).replace(
        /\n+$/u,
        '',
      )
    : '';
}

// ---- Fidelity ----

/** Inline content as runs of text with the set of marks on each. */
function runs(
  list: Md[] = [],
  marks: string[] = [],
  out: [string, string][] = [],
): [string, string][] {
  const key = [...marks].sort().join('|');
  for (const n of list) {
    if (MARKS[n.type]) runs(n.children, [...marks, n.type], out);
    else if (n.type === 'link')
      runs(n.children, [...marks, `a:${n.url}:${n.title ?? ''}`], out);
    else {
      const k =
        n.type === 'text' || n.type === 'html' ? key : `${key}#${n.type}`;
      const v = (n.value ?? '').replace(/\r\n/gu, '\n');
      const prev = out.at(-1);
      if (prev && prev[0] === k && !k.includes('#')) prev[1] += v;
      else out.push([k, v]);
    }
  }
  return out;
}

/** What a block means, without how it was spelled. */
function meaning(n: Md): unknown {
  if (n.type === 'paragraph' || n.type === 'tableCell')
    return [n.type, runs(n.children)];
  if (n.type === 'heading') return ['h', n.depth, runs(n.children)];
  const kids: unknown[] = [];
  for (const c of (n.children ?? []).map(meaning)) {
    const prev = kids.at(-1);
    if (typeof c === 'string' && typeof prev === 'string')
      kids[kids.length - 1] = prev + c;
    else kids.push(c);
  }
  switch (n.type) {
    case 'text':
    case 'html':
      return n.value!.replace(/\r\n/gu, '\n');
    case 'heading':
      return ['h', n.depth, kids];
    case 'link':
      return ['a', n.url, n.title ?? null, kids];
    case 'code':
      return ['c', n.lang || null, n.meta || null, n.value];
    case 'list':
      return ['l', Boolean(n.ordered), n.ordered ? (n.start ?? 1) : 0, kids];
    case 'listItem':
      return ['i', n.checked ?? null, kids];
    case 'table': {
      const width = n.children?.[0]?.children?.length ?? 0;
      return [
        't',
        Array.from({ length: width }, (_, i) => n.align?.[i] ?? null),
        (n.children ?? []).map((r) =>
          Array.from({ length: width }, (_, i) =>
            meaning(r.children?.[i] ?? { type: 'tableCell' }),
          ),
        ),
      ];
    }
    default:
      return [n.type, n.value ?? null, kids];
  }
}

function find(n: Md, test: (n: Md) => boolean): Md | undefined {
  if (test(n)) return n;
  for (const c of n.children ?? []) {
    const hit = find(c, test);
    if (hit) return hit;
  }
  return undefined;
}

function labelOf(n: Md, source: string): string {
  const d = find(n, isDirective);
  if (d) return d.name ?? 'Block';
  const loose = /^:{2,}([A-Za-z]\w*)/u.exec(source);
  if (loose) return loose[1];
  if (find(n, (x) => x.type === 'html')) return 'HTML';
  if (find(n, (x) => x.type === 'image' || x.type === 'imageReference'))
    return 'Image';
  if (n.type === 'definition') return 'Link reference';
  if (find(n, (x) => x.type.startsWith('footnote'))) return 'Footnote';
  return 'Markdown';
}

const refKey = (s: string): string =>
  s.replace(/\s+/gu, ' ').trim().toLowerCase();

/** The editor form of one block, or an intact copy of its source. */
function convert(
  n: Md,
  source: string,
  check?: (n: JSONContent) => JSONContent,
  refs?: Set<string>,
  how?: Reading,
): JSONContent {
  const raw = node('raw', undefined, { source, label: labelOf(n, source) });
  if (n.type === 'containerDirective' && n.name === 'Callout') {
    const lines = source.split(/\r?\n/u);
    const head = lines[0];
    const fence = /^:{3,}/u.exec(head)?.[0];
    const inner = lines.slice(1, -1).join('\n');
    if (
      fence &&
      lines.length > 2 &&
      lines.at(-1)!.trim() === fence &&
      !/^\s*(```|~~~)\S+\s+props/u.test(inner) &&
      !find({ type: 'root', children: n.children }, isDirective)
    ) {
      const content = tree(inner, how).map((c) =>
        convert(c, inner.slice(from(c), to(c)), check, refs, how),
      );
      if (content.length && content.every((c) => c.type !== 'raw'))
        try {
          const out = node('callout', content, { head });
          return check ? check(out) : out;
        } catch {
          return raw;
        }
    }
    return raw;
  }
  if (
    find(n, isDirective) ||
    (refs?.size &&
      n.type !== 'code' &&
      [...source.matchAll(/\[([^\]]+)\]/gu)].some((m) =>
        refs.has(refKey(m[1])),
      )) ||
    /^\s*:{2,}/mu.test(n.type === 'code' ? '' : source)
  )
    return raw;
  try {
    const plain = parse(source);
    if (plain.length !== 1) return raw;
    let out = block(plain[0]);
    if (check) out = check(out);
    const again = parse(stringify(out));
    if (
      again.length !== 1 ||
      JSON.stringify(meaning(again[0])) !== JSON.stringify(meaning(plain[0]))
    )
      return raw;
    return out;
  } catch {
    return raw;
  }
}

/** Markdown reads a checklist right after bullets as one list. */
function splitList(n: Md): Md[] {
  if (n.type !== 'list' || n.ordered) return [n];
  const task = (i: Md): boolean => typeof i.checked === 'boolean';
  const groups: Md[][] = [];
  for (const i of n.children ?? []) {
    const g = groups.at(-1);
    if (g && task(g[0]) === task(i)) g.push(i);
    else groups.push([i]);
  }
  if (groups.length < 2) return [n];
  return groups.map((g) => ({
    ...n,
    children: g,
    position: { start: g[0].position!.start, end: g.at(-1)!.position!.end },
  }));
}

interface Kept {
  source: string;
  /** Whitespace before the block. */
  gap: string;
  /** Hidden blocks that sit before this one, with the gap after them. */
  hidden?: string;
  /** How the editor would have written it. */
  canon: string;
}

export interface Loaded {
  /** Frontmatter and any leading title, kept as written. */
  prefix: string;
  /** The leading title held in `prefix`, if any. */
  title: string;
  suffix: string;
  /** Hidden blocks after the last one shown. */
  tail?: string;
  kept: Kept[];
  doc: JSONContent;
  original: string;
}

const plainText = (n: Md): string =>
  n.value ?? (n.children ?? []).map(plainText).join('');

/**
 * `check` passes content through the editor's schema, so what is compared
 * later is what the editor holds.
 */
export function load(
  text: string,
  check?: (n: JSONContent) => JSONContent,
  holdTitle = true,
  how?: Reading,
): Loaded {
  const top = tree(text, how);
  let at = 0;
  let i = 0;
  let title = '';
  if (top[0]?.type === 'yaml') at = to(top[i++]);
  if (holdTitle && top[i]?.type === 'heading' && top[i].depth === 1) {
    title = plainText(top[i]);
    at = to(top[i++]);
  }
  const prefix = text.slice(0, at);
  const refs = new Set<string>();
  find(
    { type: 'root', children: top },
    (x) => (
      x.type === 'definition' && refs.add(refKey(x.identifier ?? '')),
      false
    ),
  );
  const kept: Kept[] = [];
  const content: JSONContent[] = [];
  const gone = new Set<number>();
  if (how?.hide) {
    const doc = how.read(text);
    for (const n of hiddenIn(doc.children, doc, how.hide)) gone.add(n.end);
  }
  let hidden = '';
  for (const n of top.slice(i).flatMap(splitList)) {
    if (gone.has(to(n))) {
      hidden += text.slice(at, to(n));
      at = to(n);
      continue;
    }
    // Indented code starts after its indentation in some parsers.
    let start = from(n);
    const line = text.lastIndexOf('\n', start - 1) + 1;
    if (line >= at && !text.slice(line, start).trim()) start = line;
    const source = text.slice(start, to(n));
    const out = convert(n, source, check, refs, how);
    content.push({ ...out, attrs: { ...out.attrs, keep: kept.length } });
    const gap = text.slice(at, start);
    kept.push({
      source,
      gap: hidden ? '' : gap,
      ...(hidden ? { hidden: hidden + gap } : {}),
      canon: stringify(out),
    });
    hidden = '';
    at = to(n);
  }
  return {
    prefix,
    title,
    suffix: text.slice(at),
    ...(hidden ? { tail: hidden } : {}),
    kept,
    doc: {
      type: 'doc',
      content: content.length ? content : [node('paragraph')],
    },
    original: text,
  };
}

export const save = (l: Loaded, doc: JSONContent): string => write(l, doc).text;

/** The source, and where each top-level node of `doc` starts in it. */
export function write(
  l: Loaded,
  doc: JSONContent,
): { text: string; at: number[] } {
  const at: number[] = (doc.content ?? []).map(() => -1);
  const eol = l.original.includes('\r\n') ? '\r\n' : '\n';
  const parts: { out: string; i: number; n: number }[] = [];
  const used = new Set<number>();
  for (const [k, n] of (doc.content ?? []).entries()) {
    const canon = stringify(n);
    if (!canon.trim()) continue;
    let i = typeof n.attrs?.keep === 'number' ? (n.attrs.keep as number) : -1;
    if (!l.kept[i] || used.has(i)) i = -1;
    else used.add(i);
    parts.push({
      out: i >= 0 && l.kept[i].canon === canon ? l.kept[i].source : canon,
      i,
      n: k,
    });
  }
  const fresh = (before: string): string =>
    !before
      ? ''
      : /\n\s*\n\s*$/u.test(before)
        ? ''
        : /\n$/u.test(before)
          ? eol
          : eol + eol;
  const apart = (before: string, s: string): string =>
    fresh(before) + s.trimStart();
  const placed = new Set<number>();
  let out = l.prefix;
  parts.forEach((p, k) => {
    const prev = parts[k - 1];
    const next = p.i >= 0 && (k === 0 ? p.i === 0 : prev.i === p.i - 1);
    const hidden = p.i >= 0 ? l.kept[p.i].hidden : undefined;
    if (hidden) {
      placed.add(p.i);
      out += next ? hidden : apart(out, hidden);
    } else if (next) out += l.kept[p.i].gap;
    else if (k === 0 && l.kept[0] && l.kept[0].gap.includes('\n'))
      out += l.kept[0].gap;
    else if (k === 0 && !l.prefix) out += '';
    else if (k === 0 && !l.kept.length) out += fresh(out);
    else out += k === 0 ? fresh(out) : eol + eol;
    at[p.n] = out.length;
    out += p.out;
  });
  const lost = l.kept.flatMap((b, i) =>
    b.hidden && !placed.has(i) ? [b.hidden.trim()] : [],
  );
  if (!parts.length) {
    if (!l.kept.length)
      return {
        text: l.original.startsWith(l.prefix)
          ? l.original
          : l.prefix + (l.tail ?? '') + l.suffix,
        at,
      };
    const rest = [...lost, ...(l.tail ? [l.tail.trim()] : [])].join(eol + eol);
    if (rest) return { text: l.prefix + fresh(l.prefix) + rest + eol, at };
    return { text: l.prefix ? l.prefix + eol : '', at };
  }
  const last = l.kept.length > 0 && parts.at(-1)!.i === l.kept.length - 1;
  for (const s of lost) out += fresh(out) + s;
  if (l.tail) out += last && !lost.length ? l.tail : apart(out, l.tail);
  return { text: out + (l.kept.length || l.tail ? l.suffix : eol), at };
}

/** Replaces the held leading title. */
export function retitle(l: Loaded, title: string): Loaded {
  const clean = title.replace(/\s+/gu, ' ').trim();
  if (!l.title || !clean) return l;
  const top = tree(l.prefix);
  const h = top.at(-1)!;
  const line = stringify(
    node('heading', [{ type: 'text', text: clean }], { level: 1 }),
  );
  return { ...l, title: clean, prefix: l.prefix.slice(0, from(h)) + line };
}

/** The editor form of a block whose source was edited by hand. */
export function reload(
  source: string,
  check?: (n: JSONContent) => JSONContent,
  how?: Reading,
): JSONContent[] {
  return tree(source, how).map((n) =>
    convert(n, source.slice(from(n), to(n)), check, undefined, how),
  );
}

/** Pasted plain text, when it reads as Markdown. */
export function pasted(
  text: string,
  check?: (n: JSONContent) => JSONContent,
  how?: Reading,
): JSONContent[] | null {
  const top = tree(text, how);
  const rich = top.some(
    (n) =>
      n.type !== 'paragraph' ||
      (n.children ?? []).some((c) => c.type !== 'text'),
  );
  if (!rich) return null;
  return top.map((n) =>
    convert(n, text.slice(from(n), to(n)), check, undefined, how),
  );
}

/**
 * Takes a change confined to the frontmatter without reloading the body.
 * Undefined when anything else changed.
 */
export function rehead(
  l: Loaded,
  before: string,
  after: string,
  read: (source: string) => Doc,
): Loaded | undefined {
  const a = read(before).head?.end;
  const b = read(after).head?.end;
  if (a === undefined || b === undefined) return undefined;
  if (before.slice(a) !== after.slice(b)) return undefined;
  if (l.prefix.slice(0, a) !== before.slice(0, a)) return undefined;
  const swap = (t: string): string => after.slice(0, b) + t.slice(a);
  return { ...l, prefix: swap(l.prefix), original: swap(l.original) };
}
