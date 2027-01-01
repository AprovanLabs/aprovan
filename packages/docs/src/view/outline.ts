import { isStaged, readDeck } from '../deck/model.js';
import { sections, slides, type Section, type Slide } from '../outline.js';
import { isBlock, textOf, walk, type Doc, type Node } from '../parse.js';

export type Hide = (nodes: Node[], doc: Doc) => Set<Node> | undefined;

const NOTHING = new Set<Node>();
export const hiddenIn = (nodes: Node[], doc: Doc, hide?: Hide): Set<Node> =>
  hide?.(nodes, doc) ?? NOTHING;

export const isNote = (n: Node): boolean => isBlock(n) && n.name === 'notes';

/** Nodes that draw nothing. */
export const isQuiet = (n: Node): boolean =>
  n.type === 'definition' ||
  (n.type === 'html' && /^<!--[\s\S]*-->$/u.test((n.value ?? '').trim()));

export interface Outline {
  sections: Section[];
  /** The section each top-level heading opens. */
  at: Map<Node, Section>;
  defs: Map<string, string>;
}

const outlines = new WeakMap<Doc, Outline>();
export function outlineOf(doc: Doc): Outline {
  let o = outlines.get(doc);
  if (o) return o;
  const all = sections(doc);
  const at = new Map<Node, Section>();
  doc.children
    .filter((n) => n.type === 'heading')
    .forEach((n, i) => at.set(n, all[i]!));
  const defs = new Map<string, string>();
  walk(doc.children, (n) => {
    if (n.type === 'definition' && n.identifier)
      defs.set(n.identifier.toLowerCase(), n.url ?? '');
  });
  outlines.set(doc, (o = { sections: all, at, defs }));
  return o;
}

export interface Part {
  /** Leaves out a leading `#` heading with this text. */
  title?: string;
  /** Only the content under this heading, or the block with this id. */
  section?: string;
  /** At most this many top-level nodes. */
  limit?: number;
}

/** The nodes of a document that a view shows. */
export function partOf(
  doc: Doc,
  { title, section, limit }: Part = {},
  hide?: Hide,
): Node[] {
  const gone = hiddenIn(doc.children, doc, hide);
  let nodes = doc.children.filter((n) => !gone.has(n));
  const staged = section && isStaged(doc) ? readDeck(doc)!.slides.find((x) => x.id === section && (x.stable || !x.heading)) : undefined;
  const s = staged
    ? { bodyStart: staged.heading?.end ?? staged.start, end: staged.end }
    : section
      ? outlineOf(doc).sections.find((x) => x.id === section)
      : undefined;
  let hit: Node | undefined;
  if (section && !s)
    walk(doc.children, (n) => {
      if (!hit && isBlock(n) && n.id === section) hit = n;
    });
  if (s) nodes = nodes.filter((n) => n.start >= s.bodyStart && n.start < s.end);
  else if (hit) nodes = [hit];
  else {
    const first = nodes[0];
    if (
      title !== undefined &&
      first?.type === 'heading' &&
      first.depth === 1 &&
      textOf(first).trim() === title.trim()
    )
      nodes = nodes.slice(1);
  }
  if (limit === undefined && !s) return nodes;
  nodes = nodes.filter((n) => !isNote(n) && n.type !== 'definition');
  while (nodes.at(-1)?.type === 'thematicBreak') nodes = nodes.slice(0, -1);
  return limit === undefined ? nodes : nodes.slice(0, limit);
}

export interface ShownSlide extends Slide {
  sections: string[];
}

/** The slides of a deck, without hidden nodes. */
export function slidesOf(doc: Doc, title: string, hide?: Hide): ShownSlide[] {
  const gone = hiddenIn(doc.children, doc, hide);
  const { at } = outlineOf(doc);
  const shown = gone.size
    ? { ...doc, children: doc.children.filter((n) => !gone.has(n)) }
    : doc;
  return slides(shown).map((s) => {
    const head = s.nodes.find((n) => n.type === 'heading');
    return {
      ...s,
      title: head ? s.title : title,
      sections: s.nodes.flatMap((n) => {
        const x = at.get(n);
        return x && x.depth > 1 ? [x.id] : [];
      }),
    };
  });
}
