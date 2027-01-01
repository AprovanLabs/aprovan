// Changes slides and areas in a deck's source.
import { applyEdits, headOf, setMeta, updateBlock, writeBlock, type BlockChange } from '../edit.js';
import { DocError, isProps, own, put, type Json, type Props } from '../json.js';
import { eolOf, lineStart, quoteValue, withEol } from '../markdown.js';
import { patchNested } from '../nested.js';
import { slug } from '../outline.js';
import { blocksOf, isBlock, parse, readings, type BlockNode, type Doc, type Node } from '../parse.js';
import { resolveRef, splitRef } from '../refs.js';
import { ITEM_ID } from '../typed/declared.js';
import { fail } from '../typed/model.js';
import type { Patch } from '../typed/types.js';
import { toNumber } from '../values.js';
import { isColor } from './blocks.js';
import { isLayout, LAYOUTS, SLOTS, type LayoutName, type SlotName } from './layouts.js';
import { defaultLayout, isAreaBlock, isNotes, isSlideBlock, readDeck, rectIn, type DeckArea, type DeckModel, type DeckSlide } from './model.js';

type Read = (source: string) => Doc;

/** A slide by id or by position. */
export type SlideKey = string | number;

const missing = (why: string): never => {
  throw new DocError('not-found', why);
};

function open(d: Doc | string): DeckModel {
  const doc = typeof d === 'string' ? parse(d) : d;
  const deck = readDeck(doc) ?? fail('This deck has no deck settings in its frontmatter');
  if (deck.readOnly) throw new DocError('read-only', 'This deck is read-only here');
  return deck;
}

const readerOf = (doc: Doc): Read => {
  const how = readings.get(doc);
  return (s) => parse(s, how);
};

function find(deck: DeckModel, key: SlideKey): DeckSlide {
  const s = typeof key === 'number' ? deck.slides[key] : deck.slides.find((x) => x.id === key);
  return s ?? missing(`There is no slide ${key}`);
}

const nl = (deck: DeckModel): string => eolOf(deck.doc.source);
const join = (deck: DeckModel, parts: string[]): string =>
  parts.filter((p) => p.trim()).join(nl(deck) + nl(deck));
const src = (deck: DeckModel, n: Node): string => {
  const s = deck.doc.source;
  const line = lineStart(s, n.start);
  return s.slice(s.slice(line, n.start).trim() ? n.start : line, n.end);
};
const nodesOf = (deck: DeckModel, s: DeckSlide): Node[] =>
  deck.doc.children.filter((n) => n.start >= s.start && n.end <= s.end);
const startOf = (deck: DeckModel, n: Node): number => n.end - src(deck, n).length;
const whole = (deck: DeckModel, s: DeckSlide): string => {
  const first = nodesOf(deck, s)[0];
  return first ? deck.doc.source.slice(startOf(deck, first), s.end) : '';
};

/** Replaces the source of one slide. */
function swap(deck: DeckModel, s: DeckSlide, text: string): string {
  const source = deck.doc.source;
  const first = nodesOf(deck, s)[0];
  if (!first) return rebuild(deck, [text]);
  return applyEdits(source, [{ start: startOf(deck, first), end: s.end, text }]);
}

/** Writes the slides again in a new order. */
function rebuild(deck: DeckModel, parts: string[]): string {
  const source = deck.doc.source;
  const eol = nl(deck);
  const first = deck.doc.children[0];
  const lead = first ? source.slice(0, lineStart(source, first.start)) : source.trimEnd() + eol + eol;
  const body = join(deck, parts);
  return body ? lead + body + eol : source.slice(0, deck.doc.head?.end ?? 0) + eol;
}

// ---- Writing blocks ----

const attr = (k: string, v: Json): string =>
  k === 'hidden' && v === true
    ? 'hidden'
    : typeof v === 'number' || (typeof v === 'string' && /^[\w./-]+$/u.test(v) && ['layout', 'slot', 'x', 'y', 'w', 'h'].includes(k))
      ? `${k}=${v}`
      : `${k}="${quoteValue(String(v))}"`;

const attrs = (id: string | undefined, props: Props): string => {
  const all = [...(id ? [`#${id}`] : []), ...Object.entries(props).map(([k, v]) => attr(k, v))];
  return all.length ? `{${all.join(' ')}}` : '';
};

export const writeSlide = (id: string | undefined, props: Props): string => `::Slide${attrs(id, props)}`;

/** An `Area` block around `body`. */
export function writeArea(id: string | undefined, props: Props, body: string): string {
  const out = writeBlock({ name: 'Area', props: {}, body });
  return out.replace(/^(:{3,})Area/u, (_, c: string) => `${c}Area${attrs(id, props)}`);
}

const writeNotes = (body: string): string => (body.trim() ? writeBlock({ name: 'notes', props: {}, body: body.trim() }) : '');

/** Changes a block that stands on its own. */
function changed(source: string, change: BlockChange, read: Read): string {
  const doc = read(source);
  const b = doc.children.find(isBlock);
  if (!b) return fail("This block can't be read");
  return updateBlock(doc, b, change);
}

const scalar = (v: Json): Json => (typeof v === 'number' || typeof v === 'boolean' ? String(v) : v);

function headingLine(depth: number, title: string): string {
  const t = title.replace(/\s+/gu, ' ').trim();
  if (!t) fail('A slide needs a title');
  return `${'#'.repeat(depth)} ${t.replace(/(\s)(#+\s*)$/u, '$1\\$2')}`;
}

/** An id for a new slide or area that nothing in the deck uses. */
export function freshId(deck: DeckModel, like: string): string {
  let base = slug(like).replace(/[^a-z0-9-]/gu, '').replace(/^-+|-+$/gu, '').slice(0, 40) || 'slide';
  if (!/^[a-z]/u.test(base)) base = `s-${base}`;
  const used = new Set([...deck.slides.flatMap((s) => s.anchors), ...blocksOf(deck.doc.children).flatMap((b) => (b.id ? [b.id] : []))]);
  let id = base;
  for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
  return id;
}

// ---- Checking values ----

function checkLayout(v: Json): LayoutName {
  return isLayout(v) ? v : fail(`layout must be one of ${LAYOUTS.join(', ')}`);
}
function checkBackground(v: Json): string {
  if (isColor(v)) return v as string;
  if (typeof v === 'string' && !v.trim().startsWith('#')) {
    const t = resolveRef('', v);
    if ((t.type === 'local' || (t.type === 'invalid' && t.reason === 'outside')) && splitRef(v).path) return v;
  }
  return fail('background must be a #rrggbb color or an image');
}
const checkText = (k: string, v: Json): string => (typeof v === 'string' ? v : fail(`${k} must be text`));

function checkBody(body: string, read: Read): void {
  const doc = read(body);
  if (doc.head) fail("A slide's body can't start with frontmatter");
  if (doc.children.some((n) => n.type === 'heading' && n.depth === 2))
    fail("A slide's body can't hold a ## heading. Add another slide instead");
  if (doc.children.some(isSlideBlock)) fail("A slide's body can't hold a Slide block");
}

// ---- Slides ----

export interface SlideChange {
  /** Gives the slide a stable id. */
  id?: string;
  title?: string;
  layout?: LayoutName | null;
  hidden?: boolean | null;
  background?: string | null;
  /** Everything after the heading and the Slide block, except notes. */
  body?: string;
  notes?: string;
}

/** The Markdown of a slide after its heading and Slide block, without notes. */
export const slideBody = (deck: DeckModel, s: DeckSlide): string =>
  join(deck, nodesOf(deck, s).filter((n) => n !== s.heading && n !== s.settings && !isNotes(n)).map((n) => src(deck, n)));

export const slideNotes = (s: DeckSlide): string => s.noteBlocks.map((n) => n.body ?? '').join('\n\n');

/** Changes one slide. */
export function setSlide(d: Doc | string, key: SlideKey, c: SlideChange): string {
  const deck = open(d);
  const s = find(deck, key);
  const read = readerOf(deck.doc);
  const eol = nl(deck);

  const props: Record<string, Json | undefined> = {};
  if (c.layout !== undefined) props['layout'] = c.layout === null ? undefined : checkLayout(c.layout);
  if (c.background !== undefined) props['background'] = c.background === null || c.background === '' ? undefined : checkBackground(c.background);
  if (c.hidden !== undefined) props['hidden'] = c.hidden ? 'true' : undefined;
  if (c.hidden === false && !s.hidden) delete props['hidden'];
  const id = c.id ?? s.settings?.id;
  const touched = Object.keys(props).length > 0 || (c.id !== undefined && c.id !== s.settings?.id);

  let block = s.settings ? src(deck, s.settings) : '';
  if (touched) {
    if (s.settings) {
      block = changed(block, { ...(c.id ? { id: c.id } : {}), props }, read);
      const now = read(block).children.find(isBlock);
      if (now && !now.id && !now.label && !Object.keys(now.props).length) block = '';
    } else {
      const made: Props = {};
      for (const [k, v] of Object.entries(props)) if (v !== undefined) made[k] = k === 'hidden' ? true : v;
      if (id || Object.keys(made).length) block = writeSlide(id, made);
    }
  }

  const title = c.title?.replace(/\s+/gu, ' ').trim();
  const retitled = title !== undefined && title !== s.title;
  let head = s.heading ? src(deck, s.heading) : '';
  if (retitled) head = headingLine(s.heading?.depth ?? (s.cover ? 1 : 2), title);

  if (c.body !== undefined) checkBody(c.body, read);
  const nodes = nodesOf(deck, s);

  // In place when only existing pieces change.
  if (c.body === undefined && c.notes === undefined && s.settings && block && (s.heading || !retitled)) {
    const edits = [{ start: s.settings.start, end: s.settings.end, text: block }];
    if (retitled) edits.push({ start: s.heading!.start, end: s.heading!.end, text: head });
    return applyEdits(deck.doc.source, edits);
  }
  if (c.body === undefined && c.notes === undefined && !touched && s.heading)
    return retitled ? applyEdits(deck.doc.source, [{ start: s.heading.start, end: s.heading.end, text: head }]) : deck.doc.source;

  const rest = nodes.filter((n) => n !== s.heading && n !== s.settings);
  const lead = s.settings && s.heading && s.settings.start < s.heading.start ? [block, head] : [head, block];
  const notes = c.notes === undefined ? s.noteBlocks.map((n) => src(deck, n)) : [withEol(writeNotes(c.notes), eol)];
  let tail: string[];
  if (c.body !== undefined) tail = [withEol(c.body.trim(), eol), ...notes];
  else if (c.notes !== undefined) {
    const at = rest.findIndex(isNotes);
    const kept = rest.filter((n) => !isNotes(n)).map((n) => src(deck, n));
    kept.splice(at < 0 ? kept.length : at, 0, ...notes);
    tail = kept;
  } else tail = rest.map((n) => src(deck, n));
  return swap(deck, s, join(deck, [...lead, ...tail]));
}

export interface NewSlide extends Omit<SlideChange, 'title'> {
  title: string;
  /** Where it goes, counting from 0. Defaults to the end. */
  index?: number;
}

function compose(deck: DeckModel, n: NewSlide): string {
  const read = readerOf(deck.doc);
  const props: Props = {};
  if (n.layout != null) props['layout'] = checkLayout(n.layout);
  if (n.background != null && n.background !== '') props['background'] = checkBackground(n.background);
  if (n.hidden) props['hidden'] = true;
  if (n.body) checkBody(n.body, read);
  const eol = nl(deck);
  return join(deck, [
    headingLine(2, n.title),
    n.id || Object.keys(props).length ? writeSlide(n.id, props) : '',
    withEol((n.body ?? '').trim(), eol),
    withEol(writeNotes(n.notes ?? ''), eol),
  ]);
}

/** The first position a `##` slide can take. */
const floor = (deck: DeckModel): number => (deck.slides[0]?.cover ? 1 : 0);
const place = (deck: DeckModel, i: number, last: number): number => Math.max(floor(deck), Math.min(Math.round(i), last));

/** Adds a slide. */
export function addSlide(d: Doc | string, n: NewSlide): string {
  const deck = open(d);
  const text = compose(deck, n);
  const parts = deck.slides.map((s) => whole(deck, s));
  if (!deck.doc.children.length) return rebuild(deck, [text]);
  const at = place(deck, n.index ?? parts.length, parts.length);
  if (at === parts.length) {
    const eol = nl(deck);
    return deck.doc.source.trimEnd() + eol + eol + text + eol;
  }
  parts.splice(at, 0, text);
  return rebuild(deck, parts);
}

/** Moves a slide to position `to`. The cover stays first. */
export function moveSlide(d: Doc | string, key: SlideKey, to: number): string {
  const deck = open(d);
  const s = find(deck, key);
  if (s.cover) {
    if (to === 0) return deck.doc.source;
    fail('The cover stays first');
  }
  const at = place(deck, to, deck.slides.length - 1);
  if (at === s.index) return deck.doc.source;
  const parts = deck.slides.map((x) => whole(deck, x));
  const [moved] = parts.splice(s.index, 1);
  parts.splice(at, 0, moved!);
  return rebuild(deck, parts);
}

export function removeSlide(d: Doc | string, key: SlideKey): string {
  const deck = open(d);
  const s = find(deck, key);
  return rebuild(deck, deck.slides.filter((x) => x !== s).map((x) => whole(deck, x)));
}

/** Copies a slide after itself, with new ids for its blocks. */
export function duplicateSlide(d: Doc | string, key: SlideKey): string {
  const deck = open(d);
  const s = find(deck, key);
  const read = readerOf(deck.doc);
  let text = whole(deck, s);
  if (s.cover) {
    const rest = nodesOf(deck, s).filter((n) => n !== s.heading).map((n) => src(deck, n));
    text = join(deck, [headingLine(2, s.title || 'Cover'), ...rest]);
  }
  const used = new Set<string>();
  const ids = blocksOf(read(text).children).filter((b) => b.id && !b.broken);
  for (const b of ids) {
    let id = freshId(deck, b.id!);
    for (let i = 2; used.has(id); i++) id = freshId(deck, `${b.id}-${i}`);
    used.add(id);
    const doc = read(text);
    const now = blocksOf(doc.children).find((x) => x.id === b.id)!;
    text = updateBlock(doc, now, { id });
  }
  const parts = deck.slides.map((x) => whole(deck, x));
  parts.splice(s.index + 1, 0, text);
  return rebuild(deck, parts);
}

// ---- Areas ----

/** The Markdown one area holds. */
export function areaBody(deck: DeckModel, s: DeckSlide, i: number): string {
  const a = s.areas[i] ?? missing('There is no such area');
  if (i > 0) return a.node?.body ?? '';
  return join(deck, loose(deck, s).map((n) => (n === a.node ? (n.body ?? '') : src(deck, n))));
}

const loose = (deck: DeckModel, s: DeckSlide): Node[] =>
  nodesOf(deck, s).filter(
    (n) => n !== s.heading && n !== s.settings && !isNotes(n) && !isSlideBlock(n) && (!isAreaBlock(n) || n === s.areas[0]!.node),
  );

/** Replaces the Markdown of one area. */
export function setAreaBody(d: Doc | string, key: SlideKey, i: number, body: string): string {
  const deck = open(d);
  const s = find(deck, key);
  const a = s.areas[i] ?? missing('There is no such area');
  if (areaBody(deck, s, i).trim() === body.trim()) return deck.doc.source;
  const read = readerOf(deck.doc);
  if (a.node) {
    const extra = i === 0 ? loose(deck, s).filter((n) => n !== a.node) : [];
    if (!extra.length) return updateBlock(deck.doc, a.node, { body });
    const parts = nodesOf(deck, s).flatMap((n) =>
      n === a.node ? [changed(src(deck, n), { body }, read)] : extra.includes(n) ? [] : [src(deck, n)],
    );
    return swap(deck, s, join(deck, parts));
  }
  checkBody(body, read);
  const mine = new Set(loose(deck, s));
  const nodes = nodesOf(deck, s);
  const text = withEol(body.trim(), nl(deck));
  const held = nodes.filter((n) => mine.has(n));
  const together = held.length > 0 && nodes.slice(nodes.indexOf(held[0]!), nodes.indexOf(held.at(-1)!) + 1).every((n) => mine.has(n));
  if (together && text) {
    return applyEdits(deck.doc.source, [{ start: startOf(deck, held[0]!), end: held.at(-1)!.end, text }]);
  }
  const parts: string[] = [];
  let done = false;
  for (const n of nodes) {
    if (mine.has(n)) {
      if (!done) parts.push(text);
      done = true;
      continue;
    }
    if (!done && !held.length && n !== s.heading && n !== s.settings) {
      parts.push(text);
      done = true;
    }
    parts.push(src(deck, n));
  }
  if (!done) parts.push(text);
  return swap(deck, s, join(deck, parts));
}

/** Adds an area to a slide, before its notes. */
export function addArea(d: Doc | string, key: SlideKey, props: Props, body: string, id?: string): string {
  const deck = open(d);
  const s = find(deck, key);
  const area = withEol(writeArea(id, props, body), nl(deck));
  const nodes = nodesOf(deck, s);
  const at = nodes.findIndex(isNotes);
  const parts = nodes.map((n) => src(deck, n));
  parts.splice(at < 0 ? parts.length : at, 0, area);
  return swap(deck, s, join(deck, parts));
}

/** Fills a slot, whether or not an area holds it yet. */
export function setSlot(d: Doc | string, key: SlideKey, slot: SlotName, body: string): string {
  const deck = open(d);
  const s = find(deck, key);
  const i = s.areas.findIndex((a) => a.slot === slot);
  if (i >= 0) return setAreaBody(deck.doc, s.index, i, body);
  return body.trim() ? addArea(deck.doc, s.index, { slot }, body) : deck.doc.source;
}

/** Changes layout and moves the right column into main when it has no place. */
export function setLayout(d: Doc | string, key: SlideKey, layout: LayoutName): string {
  const deck = open(d);
  const s = find(deck, key);
  const read = readerOf(deck.doc);
  let out = deck.doc.source;
  if (layout !== 'split') {
    const edits = nodesOf(deck, s)
      .filter((n): n is BlockNode => isAreaBlock(n) && own(n.props, 'slot') === 'right' && !rectIn(n.props))
      .map((n) => ({ start: n.start, end: n.end, text: withEol(n.body ?? '', nl(deck)) }));
    out = applyEdits(out, edits);
  }
  return setSlide(read(out), s.index, { layout: layout === defaultLayout(s.cover) ? null : layout });
}

// ---- Settings ----

/** Sets keys of the `deck` mapping. `undefined` removes one. */
export function setDeck(d: Doc | string, changes: Record<string, Json | undefined>): string {
  const doc = typeof d === 'string' ? parse(d) : d;
  const raw = own(doc.meta, 'deck');
  const next: Props = isProps(raw) ? { ...raw } : {};
  if (isProps(raw)) open(doc);
  const head = headOf(doc);
  let inner = isProps(raw) && head ? head.inner : undefined;
  for (const [k, v] of Object.entries(changes)) {
    if (inner !== undefined) inner = patchNested(inner, ['deck'], k, v, eolOf(doc.source));
    if (v === undefined) delete next[k];
    else put(next, k, v);
  }
  if (head && inner !== undefined) return head.open + inner + head.close + doc.source.slice(doc.head!.end);
  return setMeta(doc, { deck: next });
}

// ---- Patches ----

const SLIDE_KEYS = ['layout', 'hidden', 'background', 'title', 'body', 'index'];
const AREA_KEYS = ['slot', 'x', 'y', 'w', 'h', 'body'];

function only(e: Props, keys: string[], what: string): void {
  for (const k of Object.keys(e))
    if (k !== 'id' && !keys.includes(k)) fail(`${what} has no field ${k}. It takes ${keys.join(', ')}`);
}

function slideChange(e: Props): SlideChange & { index?: number } {
  only(e, SLIDE_KEYS, 'A slide');
  const c: SlideChange & { index?: number } = {};
  const get = (k: string): Json | undefined => own(e, k);
  const layout = get('layout');
  if (layout !== undefined) c.layout = layout === null ? null : checkLayout(layout);
  const hidden = get('hidden');
  if (hidden !== undefined) c.hidden = hidden === null || typeof hidden === 'boolean' ? hidden : fail('hidden must be true or false');
  const bg = get('background');
  if (bg !== undefined) c.background = bg === null ? null : checkBackground(bg);
  const title = get('title');
  if (title !== undefined) c.title = checkText('title', title);
  const body = get('body');
  if (body !== undefined) c.body = body === null ? '' : checkText('body', body);
  const index = get('index');
  if (index !== undefined) c.index = Number.isInteger(index) && (index as number) >= 0 ? (index as number) : fail('index is a whole number from 0');
  return c;
}

function patchArea(doc: Doc, a: DeckArea, e: Props): string {
  only(e, AREA_KEYS, 'An area');
  const node = a.node!;
  const props: Record<string, Json | undefined> = {};
  const slot = own(e, 'slot');
  const box = ['x', 'y', 'w', 'h'];
  if (slot !== undefined) {
    if (slot !== null && !SLOTS.includes(slot as SlotName)) fail(`slot must be one of ${SLOTS.join(', ')}`);
    props['slot'] = slot ?? undefined;
    if (slot !== null) for (const k of box) if (Object.hasOwn(node.props, k)) props[k] = undefined;
  }
  for (const k of box) {
    const v = own(e, k);
    if (v === undefined) continue;
    if (v === null) props[k] = undefined;
    else {
      const n = toNumber(v) ?? fail(`${k} must be a number`);
      props[k] = scalar(n);
      if (Object.hasOwn(node.props, 'slot') && slot === undefined) props['slot'] = undefined;
    }
  }
  const next: Props = { ...node.props };
  for (const [k, v] of Object.entries(props))
    if (v === undefined) delete next[k];
    else next[k] = v;
  if (box.some((k) => Object.hasOwn(next, k))) {
    if (!rectIn(next)) fail('An area needs all of x, y, w, and h, with w and h above 0');
    if (Object.hasOwn(next, 'slot')) fail('An area takes slot or x, y, w, h');
  }
  const body = own(e, 'body');
  return updateBlock(doc, node, {
    props,
    ...(body !== undefined ? { body: body === null ? '' : checkText('body', body) } : {}),
  });
}

/** Applies a patch to slides and areas by id. */
export function patchDeck(d: Doc | string, p: Patch, other: (source: string, p: Patch) => string): string {
  let deck = open(d);
  const read = readerOf(deck.doc);
  if ((p.set !== undefined && !Array.isArray(p.set)) || (p.remove !== undefined && !Array.isArray(p.remove)))
    fail('A patch is { set: [...], remove: [...] }');
  const area = (id: string): DeckArea | undefined =>
    deck.slides.flatMap((s) => s.areas).find((a) => a.id === id);
  const slide = (id: string): DeckSlide | undefined => deck.slides.find((s) => s.id === id);
  const then = (out: string): void => {
    if (out !== deck.doc.source) deck = open(read(out));
  };
  for (const id of p.remove ?? []) {
    const s = slide(id);
    const a = area(id);
    if (s) then(removeSlide(deck.doc, s.index));
    else if (a?.node) {
      const source = deck.doc.source;
      const after = /^\s*/u.exec(source.slice(a.node.end))![0].length;
      const end = a.node.end + after;
      const start = end === source.length ? source.slice(0, a.node.start).trimEnd().length : a.node.start;
      then(applyEdits(source, [{ start, end, text: end === source.length ? nl(deck) : '' }]));
    }
    else then(other(deck.doc.source, { remove: [id] }));
  }
  for (const e of p.set ?? []) {
    if (!isProps(e) || typeof e['id'] !== 'string' || !e['id']) return fail('Each entry in set needs an id');
    const id = e['id'];
    const a = area(id);
    const s = deck.slides.find((x) => x.id === id);
    if (a) then(patchArea(deck.doc, a, e));
    else if (s) {
      const { index, ...c } = slideChange(e);
      then(setSlide(deck.doc, s.index, c));
      if (index !== undefined) then(moveSlide(deck.doc, s.index, index));
    } else if (blocksOf(deck.doc.children).some((b) => b.id === id) || own(e, 'name') !== undefined)
      then(other(deck.doc.source, { set: [e] }));
    else {
      const c = slideChange(e);
      if (c.title === undefined) missing(`There is no slide or area ${id}. Give title to add a slide`);
      if (!ITEM_ID.test(id)) fail(`${id} is not a usable id. Use letters, digits, - and _`);
      then(addSlide(deck.doc, { ...c, id, title: c.title! }));
    }
  }
  return deck.doc.source;
}
