// Documents, compared per frontmatter key and per top-level block.
import { gaps, align } from '../align.js';
import { boundBy, docAnswers } from '../answers.js';
import { headOf } from '../edit.js';
import { answered } from './answers.js';
import { nameOf, stemOf } from '../files.js';
import { equal, isProps, own, put, type Json, type Props } from '../json.js';
import { eolOf, lineStart, nextLine } from '../markdown.js';
import { sections, type Section } from '../outline.js';
import {
  blocksOf,
  isBlock,
  parse,
  textOf,
  type Doc,
  type MarkdownNode,
  type Node,
} from '../parse.js';
import { splitRef } from '../refs.js';
import { splitEntries, writeYaml, type Entries, type Entry } from '../yaml.js';
import { order, rewriteEntry, show, yamlSpans } from './data.js';
import {
  assemble,
  MAX_HUNKS,
  pair,
  sequence,
  spanOf,
  textIn,
  walkGaps,
  type Sequence,
  type Slot,
} from './sequence.js';
import { draft } from './text.js';
import type { Draft, Plan, Say } from './types.js';
import { bag, clip, likeness, oneLine, quoted, tally, words } from './words.js';

import type { Span } from '../types.js';

type Range = [number, number];

// ---- Reading ----

/** The readable text of a node, with its parts on separate lines. */
export function prose(n: Node): string {
  if (isBlock(n)) {
    const title =
      n.label ??
      (typeof own(n.props, 'title') === 'string'
        ? (n.props['title'] as string)
        : '');
    return [title, ...n.children.map(prose)].filter(Boolean).join('\n');
  }
  const kids = n.children ?? [];
  switch (n.type) {
    case 'list':
    case 'listItem':
    case 'blockquote':
    case 'table':
    case 'footnoteDefinition':
      return kids.map(prose).join('\n');
    case 'tableRow':
      return kids.map(prose).join(' | ');
    case 'code':
    case 'html':
      return n.value ?? '';
    case 'definition':
      return '';
    default:
      return textOf(n).replace(/[ \t]*(?:\r\n|\r|\n)[ \t]*/gu, ' ');
  }
}

interface Item {
  node: Node;
  text: string;
  /** What must agree for two items to be one edited thing. */
  family: string;
  section?: Section;
  plain?: string;
  bag?: Map<string, number>;
}

interface Side {
  doc: Doc;
  seq: Sequence;
  items: Item[];
}

const plainOf = (i: Item): string => (i.plain ??= prose(i.node));
const bagOf = (i: Item): Map<string, number> =>
  (i.bag ??= bag(plainOf(i) || i.text));

function familyOf(n: Node): string {
  if (isBlock(n)) return `:${n.name}`;
  if (n.type === 'list') return n.ordered ? 'ol' : 'ul';
  if (n.type === 'paragraph' && imageOf(n)) return 'image';
  return n.type;
}

function imageOf(n: Node): MarkdownNode | undefined {
  const kids = (n.children ?? []).filter(
    (c) => c.type !== 'text' || c.value?.trim(),
  );
  const c = kids[0];
  return kids.length === 1 &&
    c &&
    (c.type === 'image' || c.type === 'imageReference')
    ? c
    : undefined;
}

export const bodyStart = (doc: Doc): number =>
  doc.head ? nextLine(doc.source, doc.head.end) : 0;

function sideOf(doc: Doc): Side {
  const seq = sequence(doc.source, doc.children, bodyStart(doc));
  const heads = new Map(sections(doc).map((s) => [s.start, s]));
  let section: Section | undefined;
  const items = doc.children.map((node, i): Item => {
    section = heads.get(node.start) ?? section;
    return {
      node,
      text: seq.items[i]!.text,
      family: familyOf(node),
      ...(section ? { section } : {}),
    };
  });
  return { doc, seq, items };
}

// ---- Naming ----

const NOUNS: Record<string, string> = {
  paragraph: 'paragraph',
  heading: 'heading',
  thematicBreak: 'divider',
  blockquote: 'quote',
  ol: 'list',
  ul: 'list',
  listItem: 'list item',
  code: 'code block',
  html: 'HTML block',
  table: 'table',
  image: 'image',
  definition: 'link',
  footnoteDefinition: 'footnote',
  ':Callout': 'callout',
  ':Embed': 'embed',
  ':Table': 'table',
  ':Metrics': 'metrics block',
  ':Bars': 'chart',
  ':Chart': 'chart',
  ':notes': 'note',
  ':Choice': 'control',
  ':Toggle': 'control',
  ':Slider': 'control',
  ':Input': 'control',
  ':Option': 'option',
};

const fileName = (ref: string): string => {
  const { path, hash } = splitRef(ref);
  return clip(nameOf(stemOf(path)) || hash);
};

/** A name of its own for a block, when it has one. */
function nameOfItem(i: Item): string | undefined {
  const n = i.node;
  if (isBlock(n)) {
    const title = own(n.props, 'title') ?? own(n.props, 'label');
    const given = n.label || (typeof title === 'string' ? title : '');
    if (given.trim() && !given.startsWith('$')) return quoted(given);
    const of = own(n.props, 'of');
    if (n.name === 'Embed' && typeof of === 'string' && fileName(of))
      return fileName(of);
    return undefined;
  }
  if (i.family === 'image') {
    const alt = imageOf(n)?.alt;
    return alt?.trim() ? `the image ${quoted(alt)}` : undefined;
  }
  return undefined;
}

const VERB = {
  add: 'Added',
  del: 'Removed',
  edit: 'Edited',
  move: 'Moved',
} as const;
type Kind = keyof typeof VERB;

const titleOf = (s: Section | undefined): string | undefined =>
  s?.title ? clip(s.title, 60) : undefined;

function say(kind: Kind, i: Item, place = titleOf(i.section)): Say {
  const verb = VERB[kind];
  const whole = place ? { whole: place } : {};
  if (i.node.type === 'heading' && place) {
    return {
      verb,
      name: place,
      ...whole,
      ...(kind === 'edit' ? {} : { opens: true }),
    };
  }
  const name = nameOfItem(i);
  if (name)
    return {
      verb,
      name,
      ...whole,
      ...(place && kind !== 'edit' ? { place } : {}),
    };
  if (kind === 'edit' && place) return { verb, name: place, ...whole };
  const noun = NOUNS[i.family] ?? 'block';
  if (place) return { verb, noun, place, many: 'block', ...whole };
  const text = oneLine(plainOf(i).slice(0, 200));
  if (
    text &&
    (i.family === 'paragraph' ||
      i.family === 'listItem' ||
      i.family === 'blockquote')
  )
    return { verb, name: quoted(text), many: noun };
  return { verb, noun, many: 'block' };
}

function where(i: Item, at = true): { at?: string; section?: string } {
  const id = isBlock(i.node) && i.node.id ? i.node.id : i.section?.id;
  return {
    ...(at && id ? { at: id } : {}),
    ...(i.section?.title ? { section: i.section.title } : {}),
  };
}

// ---- Pairing ----

const idOf = (i: Item): string | undefined =>
  isBlock(i.node) ? i.node.id : undefined;

function score(a: Item, b: Item, alone: boolean): number {
  const [x, y] = [idOf(a), idOf(b)];
  if (x && y) return x === y ? 2 : 0;
  if (a.family !== b.family) return 0;
  if (a.family === 'thematicBreak') return 0.5;
  const like = likeness(bagOf(a), bagOf(b));
  if (a.node.type === 'heading' && b.node.type === 'heading')
    return alone || like >= 0.3
      ? 0.6 + like
      : a.node.depth === b.node.depth
        ? 0.2
        : 0;
  if (isBlock(a.node) && isBlock(b.node)) {
    const [p, q] = [
      own(a.node.props, 'of') ?? own(a.node.props, 'bind'),
      own(b.node.props, 'of') ?? own(b.node.props, 'bind'),
    ];
    if (p !== undefined || q !== undefined)
      return equal(p, q) ? 1.5 : alone ? 0.5 : 0;
    return alone || like >= 0.4 ? 0.5 + like : 0;
  }
  if (
    a.family === 'ol' ||
    a.family === 'ul' ||
    a.family === 'table' ||
    a.family === 'code' ||
    a.family === 'image'
  )
    return alone || like >= 0.3 ? 0.4 + like : 0;
  return like >= (alone ? 0.3 : 0.45) ? like : 0;
}

const PROSE = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'ol',
  'ul',
  'listItem',
  'footnoteDefinition',
]);

function pieces(a: Item, b: Item) {
  const isProse =
    PROSE.has(a.family) ||
    (isBlock(a.node) && a.node.children.length > 0 && a.node.name !== 'Embed');
  if (!isProse) return {};
  const [x, y] = [plainOf(a), plainOf(b)];
  const w = x !== y ? words(x, y) : undefined;
  return w ? { words: w } : {};
}

interface Work {
  drafts: Draft[];
  slots: Slot[];
  budget: { left: number };
}

// ---- Lists ----

const ORDINAL = /^(\s*)\d+([.)])/u;

function listItems(s: Side, list: Item): { seq: Sequence; items: Item[] } {
  const kids = list.node.children ?? [];
  const src = s.doc.source;
  const spans = kids.map((k, i) => ({
    start: i ? lineStart(src, k.start) : list.node.start,
    end: k.end,
  }));
  const seq = sequence(src, spans, list.node.start, list.node.end);
  return {
    seq,
    items: kids.map((node, i) => ({
      node,
      text: seq.items[i]!.text,
      family: 'listItem',
      ...(list.section ? { section: list.section } : {}),
    })),
  };
}

/** Splits a changed list into its items. Undefined to keep it whole. */
function splitList(
  w: Work,
  A: Side,
  B: Side,
  ai: number,
  bi: number,
  eol: string,
): Slot | undefined {
  const [la, lb] = [A.items[ai]!, B.items[bi]!];
  const [na, nb] = [la.node as MarkdownNode, lb.node as MarkdownNode];
  const x = listItems(A, la);
  const y = listItems(B, lb);
  const marker = (i: Item | undefined) =>
    /^\s*(?:[-*+]|\d+([.)]))/u
      .exec(i?.text ?? '')?.[0]
      .replace(/\d+/u, '')
      .trim();
  if (marker(x.items[0]) !== marker(y.items[0])) return undefined;
  const key = (i: Item) =>
    na.ordered ? i.text.replace(ORDINAL, '$1$2') : i.text;
  const [ka, kb] = [x.items.map(key), y.items.map(key)];
  const found = gaps(align(ka, kb), kb.length);
  const kept = ka.length - found.reduce((n, g) => n + g.to - g.from, 0);
  if (!kept || found.length > 50) return undefined;

  const slots: Slot[] = [];
  const add = (a: Range, b: Range): void => {
    const [i, j] = [
      a[1] > a[0] ? x.items[a[0]] : undefined,
      b[1] > b[0] ? y.items[b[0]] : undefined,
    ];
    const kind: Kind = !i ? 'add' : !j ? 'del' : 'edit';
    let told = say(kind, (j ?? i)!);
    if (
      i?.node.type === 'listItem' &&
      j?.node.type === 'listItem' &&
      i.node.checked !== undefined &&
      j.node.checked !== undefined &&
      i.node.checked !== j.node.checked &&
      plainOf(i) === plainOf(j)
    )
      told = {
        verb: j.node.checked ? 'Checked off' : 'Unchecked',
        name: quoted(plainOf(j)),
        many: 'list item',
        ...(told.whole ? { whole: told.whole } : {}),
      };
    const d = draft(told, {
      kind,
      scope: 'block',
      ...where((j ?? i)!),
      before: textIn(x.seq, a),
      after: textIn(y.seq, b),
      ...(i && j ? pieces(i, j) : {}),
      span: spanOf(y.seq, b),
      ...(i ? { was: spanOf(x.seq, a) } : {}),
    });
    w.drafts.push(d);
    slots.push({ a, b, owner: d });
  };
  walkGaps(
    ka,
    kb,
    (a, b) => slots.push({ a, b }),
    (a, b) =>
      each(
        a,
        b,
        (i, j, alone) => score(x.items[i]!, y.items[j]!, alone),
        w.budget,
        add,
      ),
  );
  const gap = na.spread || nb.spread ? eol + eol : eol;
  return {
    a: [ai, ai + 1],
    b: [bi, bi + 1],
    mixed: (chosen) => {
      const out = assemble(
        x.seq,
        y.seq,
        slots,
        chosen,
        (_p, _n, near) => near ?? gap,
      );
      if (!na.ordered || !slots.some((s) => s.owner && chosen.has(s.owner)))
        return out;
      const counted = x.items.every(
        (i, n) => parseInt(i.text, 10) === (na.first ?? 1) + n,
      );
      if (!counted) return out;
      return renumber(out, na.first ?? 1);
    },
  };
}

function renumber(list: string, first: number): string {
  const top = parse(list).children[0];
  if (top?.type !== 'list') return list;
  let out = '';
  let at = 0;
  (top.children ?? []).forEach((k, i) => {
    const m = /^\d+/u.exec(list.slice(k.start, k.start + 10));
    if (!m) return;
    out += list.slice(at, k.start) + String(first + i);
    at = k.start + m[0].length;
  });
  return out + list.slice(at);
}

/** Calls back for each removed, added, and paired item of a stretch. */
function each(
  a: Range,
  b: Range,
  rate: (i: number, j: number, alone: boolean) => number,
  budget: { left: number },
  add: (a: Range, b: Range) => void,
): void {
  const [n, m] = [a[1] - a[0], b[1] - b[0]];
  const alone = n === 1 && m === 1;
  const pairs = pair(n, m, (i, j) => rate(a[0] + i, b[0] + j, alone), budget);
  let [i, j] = [a[0], b[0]];
  const between = (ei: number, ej: number): void => {
    for (; i < ei; i++) add([i, i + 1], [j, j]);
    for (; j < ej; j++) add([ei, ei], [j, j + 1]);
  };
  for (const [p, q] of pairs) {
    between(a[0] + p, b[0] + q);
    add([i, i + 1], [j, j + 1]);
    i++;
    j++;
  }
  between(a[1], b[1]);
}

// ---- Body ----

interface Move {
  a: Range;
  b: Range;
  kind: 'same' | 'del' | 'add' | 'edit' | 'out' | 'in';
  /** The other half of a move. */
  twin?: Move;
  owner?: Draft;
}

const movable = (i: Item): boolean =>
  i.family !== 'thematicBreak' &&
  (idOf(i) !== undefined ||
    i.node.type === 'heading' ||
    i.text.trim().length >= 12);

/** Splits a run of added or removed items: whole sections together, the rest singly. */
function runsOf(side: Side, [from, to]: Range, coarse: boolean): Range[] {
  if (coarse) return [[from, to]];
  const out: Range[] = [];
  for (let i = from; i < to; ) {
    const it = side.items[i]!;
    let end = i + 1;
    if (it.node.type === 'heading' && it.section) {
      const limit = it.section.end;
      while (end < to && side.items[end]!.node.start < limit) end++;
      const next = side.items[end];
      // Only part of a section is new: name its parts one by one.
      if (next && next.node.start < limit) end = i + 1;
    }
    out.push([i, end]);
    i = end;
  }
  return out;
}

function body(A: Side, B: Side, eol: string): Work {
  const w: Work = { drafts: [], slots: [], budget: { left: 20_000 } };
  const steps: Move[] = [];
  const ka = A.items.map((i) => i.text);
  const kb = B.items.map((i) => i.text);
  const all = gaps(align(ka, kb), kb.length);
  const size = all.reduce((n, g) => n + g.to - g.from + g.end - g.start, 0);
  const coarse = size > MAX_HUNKS * 2 || all.length > MAX_HUNKS;

  // Find moves first, so they aren't paired as edits.
  const gone = new Map<string, number[]>();
  const moved = new Map<number, number>();
  const taken = new Set<number>();
  if (!coarse) {
    for (const g of all)
      for (let i = g.from; i < g.to; i++) {
        const it = A.items[i]!;
        if (!movable(it)) continue;
        const k = idOf(it) ? `#${idOf(it)}` : it.text;
        gone.set(k, [...(gone.get(k) ?? []), i]);
      }
    if (gone.size)
      for (const g of all)
        for (let j = g.start; j < g.end; j++) {
          const it = B.items[j]!;
          if (!movable(it)) continue;
          const list = gone.get(idOf(it) ? `#${idOf(it)}` : it.text);
          const at = list?.findIndex((i) => i < g.from || i >= g.to) ?? -1;
          if (at < 0) continue;
          const [i] = list!.splice(at, 1);
          moved.set(j, i!);
          taken.add(i!);
        }
  }

  const outs = new Map<number, Move>();
  const ins: Move[] = [];
  const split = (
    r: Range,
    is: (i: number) => boolean,
    f: (r: Range, hit: boolean) => void,
  ): void => {
    for (let i = r[0]; i < r[1]; ) {
      if (is(i)) {
        f([i, i + 1], true);
        i++;
        continue;
      }
      let e = i + 1;
      while (e < r[1] && !is(e)) e++;
      f([i, e], false);
      i = e;
    }
  };
  const del = (a: Range, b: Range): void =>
    split(
      a,
      (i) => taken.has(i),
      (r, hit) => {
        if (hit) {
          const s: Move = { a: r, b, kind: 'out' };
          outs.set(r[0], s);
          steps.push(s);
        } else
          for (const q of runsOf(A, r, coarse))
            steps.push({ a: q, b, kind: 'del' });
      },
    );
  const add = (a: Range, b: Range): void =>
    split(
      b,
      (j) => moved.has(j),
      (r, hit) => {
        if (hit) {
          const s: Move = { a, b: r, kind: 'in' };
          ins.push(s);
          steps.push(s);
        } else
          for (const q of runsOf(B, r, coarse))
            steps.push({ a, b: q, kind: 'add' });
      },
    );

  for (const [idx, g] of all.entries()) {
    const prev = all[idx - 1];
    const [i0, j0] = [prev?.to ?? 0, prev?.end ?? 0];
    if (g.from > i0)
      steps.push({ a: [i0, g.from], b: [j0, g.start], kind: 'same' });
    if (coarse) {
      steps.push({
        a: [g.from, g.to],
        b: [g.start, g.end],
        kind: g.from === g.to ? 'add' : g.start === g.end ? 'del' : 'edit',
      });
      continue;
    }
    // Pair only what stayed, keeping positions in the full sequences.
    const left: number[] = [];
    const right: number[] = [];
    for (let i = g.from; i < g.to; i++) if (!taken.has(i)) left.push(i);
    for (let j = g.start; j < g.end; j++) if (!moved.has(j)) right.push(j);
    const alone =
      left.length === 1 &&
      right.length === 1 &&
      g.to - g.from === 1 &&
      g.end - g.start === 1;
    const pairs = pair(
      left.length,
      right.length,
      (i, j) => score(A.items[left[i]!]!, B.items[right[j]!]!, alone),
      w.budget,
    );
    let [i, j] = [g.from, g.start];
    for (const [p, q] of pairs) {
      const [ei, ej] = [left[p]!, right[q]!];
      if (ei > i) del([i, ei], [j, j]);
      if (ej > j) add([ei, ei], [j, ej]);
      steps.push({ a: [ei, ei + 1], b: [ej, ej + 1], kind: 'edit' });
      [i, j] = [ei + 1, ej + 1];
    }
    if (g.to > i) del([i, g.to], [j, j]);
    if (g.end > j) add([g.to, g.to], [j, g.end]);
  }
  const last = all.at(-1);
  if ((last?.to ?? 0) < ka.length)
    steps.push({
      a: [last?.to ?? 0, ka.length],
      b: [last?.end ?? 0, kb.length],
      kind: 'same',
    });

  // Consecutive items moved together are one move.
  const merged: Move[] = [];
  for (const s of steps) {
    const p = merged.at(-1);
    if (
      s.kind === 'in' &&
      p?.kind === 'in' &&
      moved.get(s.b[0]) === moved.get(p.b[1] - 1)! + 1 &&
      A.items[moved.get(s.b[0])!]!.text === B.items[s.b[0]]!.text &&
      A.items[moved.get(p.b[0])!]!.text === B.items[p.b[0]]!.text
    ) {
      p.b = [p.b[0], s.b[1]];
      continue;
    }
    merged.push(s);
  }
  const drop = new Set<Move>();
  for (const s of merged) {
    if (s.kind !== 'in') continue;
    const from = moved.get(s.b[0])!;
    const len = s.b[1] - s.b[0];
    const o = outs.get(from)!;
    o.a = [from, from + len];
    for (let k = 1; k < len; k++) drop.add(outs.get(from + k)!);
    o.twin = s;
    s.twin = o;
  }

  // Sections that kept their place under a new title.
  const renamed = new Map<Section, Section>();
  for (const s of merged) {
    if (s.kind !== 'same' && s.kind !== 'edit') continue;
    if (s.a[1] - s.a[0] !== s.b[1] - s.b[0]) continue;
    for (let k = 0; k < s.a[1] - s.a[0]; k++) {
      const [x, y] = [A.items[s.a[0] + k]!, B.items[s.b[0] + k]!];
      if (
        x.node.type === 'heading' &&
        y.node.type === 'heading' &&
        x.section &&
        y.section
      )
        renamed.set(x.section, y.section);
    }
  }
  const now = (i: Item): Item => {
    const s = i.section && renamed.get(i.section);
    return s ? { ...i, section: s } : i;
  };

  const describe = (
    kind: Kind,
    side: Side,
    r: Range,
    fix: (i: Item) => Item,
  ): Say => {
    const first = fix(side.items[r[0]]!);
    if (r[1] - r[0] === 1 || (first.node.type === 'heading' && !coarse))
      return say(kind, first);
    const says = side.items.slice(r[0], r[1]).map((i): Say => {
      const place = titleOf(fix(i).section);
      return {
        verb: VERB[kind],
        noun: NOUNS[i.family] ?? 'block',
        many: 'block',
        ...(place ? { place } : {}),
      };
    });
    const t = tally(says);
    return t.place
      ? { ...t, whole: t.place, many: 'block' }
      : { ...t, many: 'block' };
  };

  const emit = (d: Draft): Draft => (w.drafts.push(d), d);
  const same = (i: Item) => i;
  for (const s of merged) {
    if (drop.has(s)) continue;
    const slot: Slot = { a: s.a, b: s.b };
    w.slots.push(slot);
    if (s.kind === 'same') continue;
    if (s.kind === 'out') continue;
    if (s.kind === 'in') {
      const o = s.twin!;
      const [x, y] = [A.items[o.a[0]]!, B.items[s.b[0]]!];
      const edited = x.text !== y.text;
      const d = emit(
        draft(describe('move', B, s.b, same), {
          kind: 'move',
          scope: 'block',
          ...where(y),
          before: textIn(A.seq, o.a),
          after: textIn(B.seq, s.b),
          ...(edited ? pieces(x, y) : {}),
          span: spanOf(B.seq, s.b),
          was: spanOf(A.seq, o.a),
        }),
      );
      o.owner = d;
      slot.owner = d;
      continue;
    }
    const before = textIn(A.seq, s.a);
    const after = textIn(B.seq, s.b);
    const span = spanOf(B.seq, s.b);
    if (s.kind === 'add') {
      slot.owner = emit(
        draft(describe('add', B, s.b, same), {
          kind: 'add',
          scope: 'block',
          ...where(B.items[s.b[0]]!),
          before,
          after,
          span,
        }),
      );
    } else if (s.kind === 'del') {
      const x = A.items[s.a[0]]!;
      const kept = x.section && renamed.has(x.section);
      slot.owner = emit(
        draft(describe('del', A, s.a, now), {
          kind: 'del',
          scope: 'block',
          ...where(now(x), Boolean(kept)),
          before,
          after,
          span,
          was: spanOf(A.seq, s.a),
        }),
      );
    } else {
      const [x, y] = [A.items[s.a[0]]!, B.items[s.b[0]]!];
      const single = s.a[1] - s.a[0] === 1 && s.b[1] - s.b[0] === 1;
      if (single && x.node.type === 'list' && y.node.type === 'list') {
        const parts = splitList(w, A, B, s.a[0], s.b[0], eol);
        if (parts) {
          w.slots[w.slots.length - 1] = parts;
          continue;
        }
      }
      let told = single ? say('edit', y) : describe('edit', B, s.b, same);
      if (single && x.node.type === 'heading' && y.node.type === 'heading') {
        const [was, is] = [titleOf(x.section), titleOf(y.section)];
        if (was && is && was !== is)
          told = {
            verb: 'Renamed',
            name: `${was} to ${is}`,
            whole: is,
            opens: true,
          };
      }
      slot.owner = emit(
        draft(told, {
          kind: 'edit',
          scope: 'block',
          ...where(y),
          before,
          after,
          ...(single ? pieces(x, y) : {}),
          span,
          was: spanOf(A.seq, s.a),
        }),
      );
    }
  }
  // The earlier half of each move shares its owner.
  let k = 0;
  for (const s of merged) {
    if (drop.has(s)) continue;
    if (s.kind === 'out') w.slots[k]!.owner = s.owner!;
    k++;
  }
  return w;
}

// ---- Frontmatter ----

const META: Record<string, string> = {
  title: 'the title',
  summary: 'the summary',
  tags: 'the tags',
  links: 'the links',
  state: 'the variables',
  data: 'the data sources',
  import: 'the imports',
  doc: 'the format version',
};

interface Meta {
  drafts: Draft[];
  /** The frontmatter with chosen changes put back, or undefined for none. */
  undo(chosen: Set<Draft>): string | undefined;
}

const rawHead = (d: Doc): string | undefined =>
  d.head ? d.source.slice(0, d.head.end) : undefined;

/** Where each saved variable is first asked. */
function askedAt(doc: Doc): Map<string, { span: Span; section?: string }> {
  const out = new Map<string, { span: Span; section?: string }>();
  const all = sections(doc);
  for (const n of blocksOf(doc.children)) {
    const name = n.broken ? undefined : boundBy(n);
    if (name === undefined || out.has(name)) continue;
    const section = all.filter((s) => s.start <= n.start).at(-1)?.title;
    out.set(name, {
      span: { start: n.start, end: n.end },
      ...(section ? { section } : {}),
    });
  }
  return out;
}

const without = (v: Props): Props => {
  const { value: _, ...rest } = v;
  return rest;
};

function meta(a: Doc, b: Doc, eol: string): Meta {
  const [ha, hb] = [headOf(a), headOf(b)];
  const [ra, rb] = [rawHead(a), rawHead(b)];
  if (ra === rb) return { drafts: [], undo: () => rb };
  const [ea, eb] = [
    splitEntries(ha?.inner ?? '', eol),
    splitEntries(hb?.inner ?? '', eol),
  ];
  if (!ea || !eb) {
    const d = draft(
      {
        verb: !ha ? 'Added' : !hb ? 'Removed' : 'Edited',
        name: 'the document details',
      },
      {
        kind: !ha ? 'add' : !hb ? 'del' : 'edit',
        scope: 'meta',
        before: ra ?? '',
        after: rb ?? '',
        span: b.head ?? { start: 0, end: 0 },
        ...(a.head ? { was: a.head } : {}),
      },
    );
    return { drafts: [d], undo: (c) => (c.has(d) ? ra : rb) };
  }
  const index = (e: Entries) => new Map(e.entries.map((x) => [x.key, x]));
  const [ma, mb] = [index(ea), index(eb)];
  const [sa, sb] = [
    yamlSpans(ha?.inner ?? '', ha?.open.length ?? 0, 2),
    yamlSpans(hb?.inner ?? '', hb?.open.length ?? 0, 2),
  ];
  const drafts: Draft[] = [];
  const whole = new Map<string, Draft>();
  const vars = new Map<string, Draft>();
  const values = new Map<string, Draft>();
  const shared = new Set<string>();
  if (!equal(own(a.meta, 'state'), own(b.meta, 'state'))) {
    const [qa, qb] = [docAnswers(a), docAnswers(b)];
    const known = new Set(qa.map((q) => q.name));
    for (const q of qb) if (known.has(q.name)) shared.add(q.name);
    if (shared.size) {
      const [pa, pb] = [askedAt(a), askedAt(b)];
      const entry = (m: Map<string, Span>, n: string) =>
        m.get(JSON.stringify(['state', n]));
      for (const { now, draft: d } of answered(qa, qb, ({ name }) => {
        const span = pb.get(name)?.span ?? entry(sb, name);
        const was = pa.get(name)?.span ?? entry(sa, name);
        return {
          ...pb.get(name),
          ...(span ? { span } : {}),
          ...(was ? { was } : {}),
        };
      })) {
        drafts.push(d);
        values.set(now.name, d);
      }
    }
  }

  const add = (
    path: string[],
    was: Json | undefined,
    now: Json | undefined,
    told: Say,
    texts?: [string, string],
  ): Draft => {
    const id = JSON.stringify(path);
    const leaf = path.at(-1)!;
    const edge =
      sb.get(JSON.stringify(path.slice(0, -1)))?.end ??
      (hb ? hb.open.length + hb.inner.length : 0);
    const old = sa.get(id);
    const d = draft(told, {
      kind: was === undefined ? 'add' : now === undefined ? 'del' : 'edit',
      scope: 'meta',
      at: path.join('.'),
      before: texts?.[0] ?? show(leaf, was, 'yaml'),
      after: texts?.[1] ?? show(leaf, now, 'yaml'),
      span: sb.get(id) ?? { start: edge, end: edge },
      ...(old ? { was: old } : {}),
    });
    drafts.push(d);
    return d;
  };
  const verb = (was: unknown, now: unknown) =>
    was === undefined ? 'Added' : now === undefined ? 'Removed' : 'Changed';

  const keys = order(
    eb.entries.map((e) => e.key),
    ea.entries.map((e) => e.key),
  );
  for (const k of keys) {
    if (k === 'id') continue;
    const [x, y] = [ma.get(k), mb.get(k)];
    if (equal(x?.value, y?.value)) continue;
    const [vx, vy] = [x ? x.value : {}, y ? y.value : {}];
    if (
      k === 'state' &&
      isProps(vx) &&
      isProps(vy) &&
      (Object.keys(vx).length || Object.keys(vy).length)
    ) {
      for (const v of order(Object.keys(vy), Object.keys(vx))) {
        let [p, q] = [own(vx, v), own(vy, v)];
        if (equal(p, q)) continue;
        if (shared.has(v)) [p, q] = [without(p as Props), without(q as Props)];
        if (equal(p, q)) continue;
        const asks = (own(a.state, v) ?? own(b.state, v))?.saved;
        vars.set(
          v,
          add(['state', v], p, q, {
            verb: verb(p, q),
            name: `the ${asks ? 'question' : 'variable'} ${v}`,
            many: asks ? 'question' : 'variable',
          }),
        );
      }
      continue;
    }
    whole.set(
      k,
      add(
        [k],
        x?.value,
        y?.value,
        { verb: verb(x, y), name: own(META, k) ?? k, many: 'detail' },
        [x?.text.trimEnd() ?? '', y?.text.trimEnd() ?? ''],
      ),
    );
  }

  return {
    drafts,
    undo: (chosen) => {
      if (!drafts.some((d) => chosen.has(d))) return rb;
      const picked = (m: Map<string, Draft>) =>
        new Set([...m].filter(([, d]) => chosen.has(d)).map(([v]) => v));
      const [back, reset] = [picked(vars), picked(values)];
      let inner = (hb ? eb : ea).lead;
      for (const k of keys) {
        const [x, y]: (Entry | undefined)[] = [ma.get(k), mb.get(k)];
        if (k === 'state' && (back.size || reset.size)) {
          const vx = (x?.value ?? {}) as Props;
          const vy = (y?.value ?? {}) as Props;
          const next: Props = {};
          for (const v of order(Object.keys(vy), Object.keys(vx))) {
            let val = own(back.has(v) ? vx : vy, v);
            if (shared.has(v) && back.has(v) !== reset.has(v)) {
              const value = own((reset.has(v) ? vx : vy)[v] as Props, 'value');
              val = {
                ...without(val as Props),
                ...(value !== undefined ? { value } : {}),
              };
            }
            if (val !== undefined) put(next, v, val);
          }
          if (x && equal(next, vx)) inner += x.text;
          else if (Object.keys(next).length)
            inner += y
              ? rewriteEntry(y.text, k, vy, next, eol)
              : writeYaml({ [k]: next }, eol);
          continue;
        }
        const d = whole.get(k);
        inner += (d && chosen.has(d) ? x : y)?.text ?? '';
      }
      if (!inner.trim()) return undefined;
      const frame = (hb ?? ha)!;
      return frame.open + inner + frame.close;
    },
  };
}

const BLANK = /(?:\r\n|\r|\n)[ \t]*(?:\r\n|\r|\n)/u;

export function docPlan(before: string, after: string): Plan {
  const [a, b] = [parse(before), parse(after)];
  const eol = eolOf(after || before);
  const m = meta(a, b, eol);
  const [A, B] = [sideOf(a), sideOf(b)];
  const w = body(A, B, eol);
  return {
    drafts: [...m.drafts, ...w.drafts],
    undo: (chosen) => {
      const head = m.undo(chosen);
      let rest = assemble(A.seq, B.seq, w.slots, chosen, (_p, _n, near) =>
        near !== undefined && BLANK.test(near) ? near : eol + eol,
      );
      if (head === undefined)
        return b.head && !a.head
          ? rest.replace(/^(?:[ \t]*(?:\r\n|\r|\n))+/u, '')
          : rest;
      if (!b.head && rest.startsWith('\uFEFF')) rest = rest.slice(1);
      if (!b.head && rest && !/^[\r\n]/u.test(rest)) rest = eol + rest;
      const brk = b.head
        ? after.slice(b.head.end, B.seq.start)
        : before.slice(a.head!.end, A.seq.start);
      return head + (brk || (rest ? eol : '')) + rest;
    },
  };
}
