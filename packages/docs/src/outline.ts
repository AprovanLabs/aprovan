import { isProps, own, type Json } from './json.js';
import type { Span } from './markdown.js';
import {
  isBlock,
  textOf,
  walk,
  type Doc,
  type MarkdownNode,
  type Node,
} from './parse.js';

export interface Section extends Span {
  id: string;
  title: string;
  depth: number;
  /** Where the content after the heading starts. */
  bodyStart: number;
}

export const slug = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/gu, '') || 'section';

const isHeading = (n: Node): n is MarkdownNode => n.type === 'heading';

/** The sections that top-level headings open. */
export function sections(doc: Doc): Section[] {
  const used = new Set<string>();
  const out: Section[] = doc.children.filter(isHeading).map((n) => {
    const title = textOf(n).trim();
    const base = slug(title);
    let id = base;
    for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
    used.add(id);
    return {
      id,
      title,
      depth: n.depth ?? 1,
      start: n.start,
      bodyStart: n.end,
      end: doc.source.length,
    };
  });
  const open: Section[] = [];
  for (const s of out) {
    while (open.length && open.at(-1)!.depth >= s.depth)
      open.pop()!.end = s.start;
    open.push(s);
  }
  return out;
}

/** What `#hash` names in a document: a section, or else a block's id. */
export function anchor(doc: Doc, hash: string): Span | undefined {
  const s = sections(doc).find((x) => x.id === hash);
  if (s) return { start: s.start, end: s.end };
  // A Slide block's id names its whole slide.
  if (isProps(own(doc.meta, 'deck'))) {
    const slide = slides(doc).find((x) =>
      x.nodes.some((n) => isBlock(n) && n.name === 'Slide' && n.id === hash),
    );
    if (slide) return { start: slide.start, end: slide.end };
  }
  let hit: Span | undefined;
  walk(doc.children, (n) => {
    if (!hit && isBlock(n) && n.id === hash)
      hit = { start: n.start, end: n.end };
    return hit ? false : undefined;
  });
  return hit;
}

export interface Slide extends Span {
  title: string;
  /** True for the content before the first `##`. */
  cover: boolean;
  nodes: Node[];
  /** The content of `notes` blocks. */
  notes: Node[];
}

const isNote = (n: Node): boolean =>
  isBlock(n) && n.name === 'notes' && !n.broken;

/** Splits a deck at each top-level `##`. */
export function slides(doc: Doc): Slide[] {
  const groups: Node[][] = [[]];
  for (const n of doc.children) {
    if (isHeading(n) && n.depth === 2) groups.push([n]);
    else groups.at(-1)!.push(n);
  }
  const cover = groups[0]!.length > 0 || groups.length === 1;
  return groups.slice(cover ? 0 : 1).map((g, i) => {
    const head = g.find(isHeading);
    return {
      title: head ? textOf(head).trim() : titleOf(doc),
      cover: cover && i === 0,
      nodes: g.filter((n) => !isNote(n)),
      notes: g.filter(isNote).flatMap((n) => n.children ?? []),
      start: g[0]?.start ?? doc.source.length,
      end: g.at(-1)?.end ?? doc.source.length,
    };
  });
}

const given = (v: Json | undefined): string =>
  typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';

/** `tags` or `links` as a list of text. */
export const strings = (v: Json | undefined): string[] =>
  (Array.isArray(v) ? v : [v]).map(given).filter(Boolean);

const titleOf = (doc: Doc): string => {
  const h = doc.children.find((n) => isHeading(n) && n.depth === 1);
  return given(own(doc.meta, 'title')) || (h ? textOf(h).trim() : '');
};

export interface Description {
  id?: string;
  /** From frontmatter or the first `#` heading. '' when neither gives one. */
  title: string;
  /** From frontmatter or the first paragraph, at most 200 characters. */
  summary: string;
  tags: string[];
  sections: { id: string; title: string; depth: number }[];
}

/** What an index or sidebar shows about a document. */
export function describe(doc: Doc): Description {
  const id = given(own(doc.meta, 'id'));
  const para = doc.children.find((n) => n.type === 'paragraph');
  const summary = (
    given(own(doc.meta, 'summary')) || (para ? textOf(para) : '')
  )
    .replace(/\s+/gu, ' ')
    .trim();
  return {
    ...(id ? { id } : {}),
    title: titleOf(doc),
    summary:
      summary.length > 200 ? `${summary.slice(0, 199).trimEnd()}…` : summary,
    tags: strings(own(doc.meta, 'tags')),
    sections: sections(doc).map(({ id, title, depth }) => ({
      id,
      title,
      depth,
    })),
  };
}
