// Reads a staged deck: its settings, slides, and the areas on each slide.
import { isProps, own, type Json, type Props } from '../json.js';
import { describe, sections, slides, slug, type Slide } from '../outline.js';
import {
  blocksOf,
  isBlock,
  parse,
  textOf,
  type BlockNode,
  type Doc,
  type MarkdownNode,
  type Node,
  type Problem,
  type ProblemCode,
} from '../parse.js';
import { resolveRef, splitRef } from '../refs.js';
import type { Span } from '../types.js';
import { toNumber } from '../values.js';
import { isColor } from './blocks.js';
import { isLayout, isSize, layoutOf, STAGES, type DeckSize, type LayoutName, type Rect, type SlideLayout, type SlotName } from './layouts.js';

export const DECK_VERSION = 1;

export interface DeckSettings {
  version: number;
  size: DeckSize;
  width: number;
  height: number;
  /** `light`, `dark`, or a reference to a design.md. */
  theme: string;
  numbers: boolean;
  logo?: string;
}

/** Content placed on a slide. */
export interface DeckArea {
  /** The `Area` block. Absent for the content outside every area. */
  node?: BlockNode;
  id?: string;
  /** Absent for a free rectangle. */
  slot?: SlotName;
  rect: Rect;
  nodes: Node[];
}

export interface DeckSlide extends Slide {
  /** The `Slide` block's id, or else the heading's section id. */
  id: string;
  /** Whether `id` was written on the `Slide` block. */
  stable: boolean;
  index: number;
  layout: LayoutName;
  shape: SlideLayout;
  hidden: boolean;
  /** A #rrggbb color or an image reference. */
  background?: string;
  /** Its place among the slides shown, from 1. 0 when hidden. */
  number: number;
  heading?: MarkdownNode;
  settings?: BlockNode;
  /** The main slot first, then the others in source order. */
  areas: DeckArea[];
  noteBlocks: BlockNode[];
  /** Every fragment that leads to this slide. */
  anchors: string[];
}

export interface DeckModel extends DeckSettings {
  doc: Doc;
  title: string;
  readOnly: boolean;
  slides: DeckSlide[];
  problems: Problem[];
}

const is = (n: Node | undefined, name: string, form: BlockNode['form'] = 'container'): n is BlockNode =>
  n !== undefined && isBlock(n) && n.name === name && n.form === form && !n.broken;
export const isSlideBlock = (n: Node | undefined): boolean => is(n, 'Slide', 'leaf');
export const isAreaBlock = (n: Node | undefined): n is BlockNode => is(n, 'Area');
export const isNotes = (n: Node | undefined): n is BlockNode => is(n, 'notes');
const headingIn = (n: Node | undefined): MarkdownNode | undefined => (n?.type === 'heading' ? n : undefined);

/** Whether a document opts in to the fixed stage. */
export const isStaged = (d: Doc): boolean => isProps(own(d.meta, 'deck'));

const flag = (v: Json | undefined): boolean => v === true || v === '' || v === 'true';

export function rectIn(p: Props): Rect | undefined {
  const [x, y, w, h] = ['x', 'y', 'w', 'h'].map((k) => toNumber(own(p, k)));
  return x !== undefined && y !== undefined && w !== undefined && h !== undefined && w > 0 && h > 0
    ? { x, y, w, h }
    : undefined;
}

/** A reference to a file in the tree, as opposed to a bare word. */
const fileRef = (v: string): boolean => {
  const t = resolveRef('', v);
  return (t.type === 'local' || (t.type === 'invalid' && t.reason === 'outside')) && splitRef(v).path !== '';
};

/** The settings in `deck`, or undefined for an ordinary deck. */
export function deckSettings(d: Doc, problems: Problem[] = []): DeckSettings | undefined {
  const raw = own(d.meta, 'deck');
  const at = d.head ?? { start: 0, end: 0 };
  const warn = (m: string, code: ProblemCode = 'frontmatter'): void => {
    problems.push({ code, severity: 'warning', message: m, start: at.start, end: at.end });
  };
  if (raw === undefined) return undefined;
  if (!isProps(raw)) {
    warn('deck must be a mapping, such as deck: { size: "16:9" }');
    return undefined;
  }
  const v = own(raw, 'version') ?? 1;
  const version = Number.isInteger(v) && (v as number) >= 1 ? (v as number) : 1;
  if (version !== v) warn('deck.version must be a whole number', 'version');
  if (version > DECK_VERSION) warn(`Deck version ${version} opens read-only here`, 'newer-version');
  const size = own(raw, 'size') ?? '16:9';
  if (!isSize(size)) warn('deck.size must be "16:9" or "4:3"');
  let theme = own(raw, 'theme') ?? 'light';
  if (typeof theme !== 'string' || (theme !== 'light' && theme !== 'dark' && !(fileRef(theme) && /[./]/u.test(theme)))) {
    warn('deck.theme must be light, dark, or a reference to a design.md');
    theme = 'light';
  }
  const numbers = own(raw, 'numbers') ?? false;
  if (typeof numbers !== 'boolean') warn('deck.numbers must be true or false');
  const logo = own(raw, 'logo');
  const hasLogo = typeof logo === 'string' && fileRef(logo);
  if (logo !== undefined && logo !== null && !hasLogo) warn('deck.logo must be a reference to an image');
  const s: DeckSize = isSize(size) ? size : '16:9';
  return {
    version,
    size: s,
    ...STAGES[s],
    theme: theme as string,
    numbers: numbers === true,
    ...(hasLogo ? { logo: logo as string } : {}),
  };
}

export const defaultLayout = (cover: boolean): LayoutName => (cover ? 'title' : 'content');

const cache = new WeakMap<Doc, DeckModel>();

/** Reads a staged deck. Undefined when the document has no `deck` mapping. */
export function readDeck(d: Doc | string): DeckModel | undefined {
  const doc = typeof d === 'string' ? parse(d) : d;
  const hit = cache.get(doc);
  if (hit) return hit;
  const problems: Problem[] = [];
  const settings = deckSettings(doc, problems);
  if (!settings) return undefined;
  const warn = (message: string, at: Span, code: ProblemCode = 'prop', severity: Problem['severity'] = 'warning'): void => {
    problems.push({ code, severity, message, start: at.start, end: at.end });
  };
  const title = describe(doc).title;
  const byStart = new Map(sections(doc).map((s) => [s.start, s.id]));
  const taken = new Set(blocksOf(doc.children).flatMap((b) => (b.id ? [b.id] : [])));
  const used = new Set<string>();
  let count = 0;

  const list = slides(doc).map((s, index): DeckSlide => {
    const all = doc.children.filter((n) => n.start >= s.start && n.end <= s.end);
    const nodes = all.filter((n): boolean => !isNotes(n));
    const first = nodes[0];
    const second = nodes[1];
    let heading = headingIn(first);
    let block: BlockNode | undefined;
    if (heading) {
      if (isSlideBlock(second)) block = second as BlockNode;
    } else if (s.cover && isSlideBlock(first)) {
      block = first as BlockNode;
      heading = headingIn(second);
    }
    const p = block?.props ?? {};
    const asked = own(p, 'layout');
    const layout = isLayout(asked) ? asked : defaultLayout(s.cover);
    const shape = layoutOf(layout, settings.size);
    const hidden = flag(own(p, 'hidden'));
    let background = own(p, 'background');
    if (background !== undefined && !isColor(background) && !(typeof background === 'string' && fileRef(background))) {
      warn('Slide: background must be a #rrggbb color or an image', block!, 'prop', 'error');
      background = undefined;
    }

    const main: DeckArea = { slot: 'main', rect: shape.slots.main, nodes: [] };
    const areas: DeckArea[] = [main];
    for (const n of nodes) {
      if (n.start === heading?.start || n.start === block?.start) continue;
      if (isSlideBlock(n)) {
        warn('Slide belongs directly after the heading of its slide', n, 'form');
        continue;
      }
      if (!isAreaBlock(n)) {
        main.nodes.push(n);
        continue;
      }
      const id = n.id ? { id: n.id } : {};
      const free = rectIn(n.props);
      const slot = own(n.props, 'slot');
      const partial = ['x', 'y', 'w', 'h'].some((k) => Object.hasOwn(n.props, k));
      if (free) {
        if (slot !== undefined) warn('Area takes slot or x, y, w, h, and uses the rectangle', n);
        if (free.x < 0 || free.y < 0 || free.x + free.w > settings.width || free.y + free.h > settings.height)
          warn(`Area reaches outside the ${settings.width}×${settings.height} stage`, n);
        areas.push({ node: n, ...id, rect: free, nodes: n.children });
        continue;
      }
      if (partial) warn('Area needs all of x, y, w, and h', n, 'prop', 'error');
      let name: SlotName = slot === 'right' ? 'right' : 'main';
      if (!shape.slots[name]) {
        warn(`The ${layout} layout has no ${name} slot, so this Area shows in main`, n);
        name = 'main';
      }
      const area: DeckArea = { node: n, ...id, slot: name, rect: shape.slots[name]!, nodes: n.children };
      if (name === 'main' && !main.node) {
        Object.assign(main, area, { nodes: [...main.nodes, ...n.children] });
      } else areas.push(area);
    }
    for (const b of blocksOf(nodes))
      if (isAreaBlock(b) && !nodes.includes(b)) warn('An Area inside other content is drawn in place', b, 'form');

    let id = block?.id ?? (heading ? byStart.get(heading.start) : undefined) ?? (s.cover ? 'cover' : slug(s.title));
    if (!block?.id) {
      const base = id;
      for (let i = 2; taken.has(id) || used.has(id); i++) id = `${base}-${i}`;
    }
    used.add(id);
    const anchors = new Set([id]);
    for (const n of nodes) {
      const sec = byStart.get(n.start);
      if (sec) anchors.add(sec);
    }
    for (const b of blocksOf(all)) if (b.id) anchors.add(b.id);
    return {
      ...s,
      title: heading ? textOf(heading).trim() : s.cover ? title : s.title,
      id,
      stable: Boolean(block?.id),
      index,
      layout,
      shape,
      hidden,
      ...(typeof background === 'string' ? { background } : {}),
      number: hidden ? 0 : ++count,
      ...(heading ? { heading } : {}),
      ...(block ? { settings: block } : {}),
      areas,
      noteBlocks: all.filter(isNotes),
      anchors: [...anchors],
    };
  });
  const model: DeckModel = {
    ...settings,
    doc,
    title,
    readOnly: doc.readOnly || settings.version > DECK_VERSION,
    slides: list,
    problems,
  };
  cache.set(doc, model);
  return model;
}

/** The slide a fragment leads to. */
export const slideAt = (deck: DeckModel, hash: string): DeckSlide | undefined =>
  deck.slides.find((s) => s.id === hash) ?? deck.slides.find((s) => s.anchors.includes(hash));
