// Three-way merge. Pure and deterministic, so a server and an offline
// client reach the same result.
import {
  align as matches,
  gaps as hunks,
  lines,
  type Gap as Hunk,
} from './align.js';
import { mergeBoards, settleBoard } from './board/model.js';
import { wholeFile as whole, type Conflict, type Merged } from './conflict.js';
import { headOf } from './edit.js';
import { isMarkdown, kindOf } from './files.js';
import { mergeTyped, settlePointers } from './typed/index.js';
import { encodingOf } from './typed/names.js';
import { equal, isProps, own, put, readProps, type Props } from './json.js';
import { eolOf, nextLine } from './markdown.js';
import { indented, nestedOf, splitNested, type Nested } from './nested.js';
import { parse, type Doc } from './parse.js';
import { mergeData, settleData } from './review/data.js';
import { splitEntries, type Entries, type Entry } from './yaml.js';

export interface MergeOptions {
  /**
   * The file's path, which decides how to merge. Without one the text is
   * merged as a document.
   */
  path?: string;
}

type Region =
  | { same: true; from: number; to: number }
  | {
      same: false;
      base: [number, number];
      mine: [number, number];
      theirs: [number, number];
    };

function touches(a: Hunk, b: Hunk, strict: boolean): boolean {
  if (strict) return b.from <= a.to && a.from <= b.to;
  const aEmpty = a.from === a.to;
  const bEmpty = b.from === b.to;
  if (aEmpty && bEmpty) return a.from === b.from;
  if (aEmpty) return a.from > b.from && a.from < b.to;
  if (bEmpty) return b.from > a.from && b.from < a.to;
  return a.from < b.to && b.from < a.to;
}

/** Splits three sequences into shared runs and changed regions. */
function regions(
  base: string[],
  mine: string[],
  theirs: string[],
  strict: boolean,
): Region[] {
  const all = [
    ...hunks(matches(base, mine), mine.length).map((h) => ({ ...h, side: 0 })),
    ...hunks(matches(base, theirs), theirs.length).map((h) => ({
      ...h,
      side: 1,
    })),
  ].sort((x, y) => x.from - y.from || x.to - y.to || x.side - y.side);
  const out: Region[] = [];
  let at = 0;
  const shift = [0, 0];
  for (let i = 0; i < all.length; ) {
    const group = [all[i++]!];
    const from = group[0]!.from;
    let to = group[0]!.to;
    while (i < all.length) {
      const h = all[i]!;
      const span = { from, to, start: 0, end: 0 };
      if (!touches(span, h, strict) && !(h.from < to)) break;
      group.push(h);
      to = Math.max(to, h.to);
      i++;
    }
    if (from > at) out.push({ same: true, from: at, to: from });
    const side = (s: number): [number, number] => {
      const start = from + shift[s]!;
      for (const h of group)
        if (h.side === s) shift[s]! += h.end - h.start - (h.to - h.from);
      return [start, to + shift[s]!];
    };
    out.push({ same: false, base: [from, to], mine: side(0), theirs: side(1) });
    at = to;
  }
  if (at < base.length) out.push({ same: true, from: at, to: base.length });
  return out;
}

// ---- Output ----

class Output {
  text = '';
  conflicts: Conflict[] = [];
  add(s: string): void {
    this.text += s;
  }
  conflict(
    kind: Conflict['kind'],
    base: string,
    mine: string,
    theirs: string,
    key?: string,
  ): void {
    const start = this.text.length;
    this.text += mine;
    this.conflicts.push({
      kind,
      ...(key !== undefined ? { key } : {}),
      start,
      end: this.text.length,
      base,
      mine,
      theirs,
    });
  }
}

const same = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((x, i) => x === b[i]);

function mergeLines(
  out: Output,
  base: string,
  mine: string,
  theirs: string,
  kind: Conflict['kind'],
): void {
  const [b, m, t] = [lines(base), lines(mine), lines(theirs)] as [
    string[],
    string[],
    string[],
  ];
  const cut = (l: string[], [x, y]: [number, number]): string[] =>
    l.slice(x, y);
  for (const r of regions(b, m, t, true)) {
    if (r.same) {
      out.add(b.slice(r.from, r.to).join(''));
      continue;
    }
    const [x, y, z] = [cut(b, r.base), cut(m, r.mine), cut(t, r.theirs)];
    if (same(y, x)) out.add(z.join(''));
    else if (same(z, x) || same(y, z)) out.add(y.join(''));
    else out.conflict(kind, x.join(''), y.join(''), z.join(''));
  }
}

// ---- Blocks ----

interface Chunk {
  text: string;
  /** Whitespace after it. */
  gap: string;
  /** The chunk that followed it in its own version. */
  next?: string;
  last: boolean;
}

interface Body {
  lead: string;
  chunks: Chunk[];
}

function bodyOf(doc: Doc): Body {
  const src = doc.source;
  const start = doc.head ? nextLine(src, doc.head.end) : 0;
  const nodes = doc.children;
  const chunks = nodes.map((n, i): Chunk => {
    const after = nodes[i + 1];
    const c: Chunk = {
      text: src.slice(n.start, n.end),
      gap: src.slice(n.end, after ? after.start : src.length),
      last: !after,
    };
    if (after) c.next = src.slice(after.start, after.end);
    return c;
  });
  return { lead: src.slice(start, nodes[0]?.start ?? src.length), chunks };
}

type Piece =
  | { chunks: Chunk[] }
  | { merged: Output; like: Chunk }
  | { conflict: [string, string, string]; like: Chunk };

function mergeBody(
  out: Output,
  base: Body,
  mine: Body,
  theirs: Body,
  eol: string,
): void {
  const key = (c: Chunk[]): string[] => c.map((x) => x.text);
  const [b, m, t] = [base.chunks, mine.chunks, theirs.chunks];
  const [bk, mk, tk] = [key(b), key(m), key(t)];
  const map = matches(bk, mk);
  const join = (c: Chunk[]): string =>
    c.map((x, i) => (i ? gapBetween(c[i - 1]!, x, eol) : '') + x.text).join('');
  const pieces: Piece[] = [];

  for (const r of regions(bk, mk, tk, false)) {
    if (r.same) {
      pieces.push({
        chunks: m.slice(map[r.from]!, map[r.from]! + r.to - r.from),
      });
      continue;
    }
    const x = b.slice(...r.base);
    const y = m.slice(...r.mine);
    const z = t.slice(...r.theirs);
    const [xs, ys, zs] = [key(x), key(y), key(z)];
    if (same(ys, xs)) pieces.push({ chunks: z });
    else if (same(zs, xs) || same(ys, zs)) pieces.push({ chunks: y });
    else if (x.length && x.length === y.length && x.length === z.length) {
      x.forEach((c, i) => {
        const merged = new Output();
        mergeLines(merged, c.text, y[i]!.text, z[i]!.text, 'block');
        // One conflict per block reads better than several.
        if (merged.conflicts.length)
          pieces.push({
            conflict: [c.text, y[i]!.text, z[i]!.text],
            like: y[i]!,
          });
        else pieces.push({ merged, like: y[i]! });
      });
    } else
      pieces.push({
        conflict: [join(x), join(y), join(z)],
        like: (y.at(-1) ?? z.at(-1) ?? x.at(-1))!,
      });
  }

  out.add(mine.lead === base.lead ? theirs.lead : mine.lead);
  let prev: Chunk | undefined;
  const place = (c: Chunk, first: string): void => {
    if (prev) out.add(gapBetween(prev, { ...c, text: first }, eol));
  };
  for (const p of pieces) {
    if ('chunks' in p)
      for (const c of p.chunks) {
        place(c, c.text);
        out.add(c.text);
        prev = c;
      }
    else if ('merged' in p) {
      place(p.like, p.like.text);
      out.add(p.merged.text);
      prev = p.like;
    } else {
      place(p.like, p.like.text);
      out.conflict('block', ...p.conflict);
      prev = p.like;
    }
  }
  if (prev) {
    const tail = (body: Body): string => body.chunks.at(-1)?.gap ?? '';
    out.add(prev.last ? prev.gap : tail(mine) || tail(theirs) || tail(base));
  }
}

function gapBetween(a: Chunk, b: Chunk, eol: string): string {
  if (a.next === b.text) return a.gap;
  if (!a.last && /(?:\r\n|\r|\n)[ \t]*(?:\r\n|\r|\n)/u.test(a.gap))
    return a.gap;
  return eol + eol;
}

// ---- Frontmatter ----

/**
 * Merges `state` or `data` per entry. False when it has to stay one key.
 */
function mergeState(
  out: Output,
  base: Entry | undefined,
  mine: Entry,
  theirs: Entry,
  eol: string,
): boolean {
  const sides = [base, mine, theirs];
  const key = mine.key;
  if (sides.some((e) => e && !isProps(e.value))) return false;
  const split = sides.map((e) => e && splitNested(e.text, e.value, eol));
  const exact = sides.every((e, i) => !e || split[i]);
  const [b, m, t] = sides.map(
    (e, i): Nested =>
      (exact && split[i]) || nestedOf(key, (e?.value ?? {}) as Props, eol),
  ) as [Nested, Nested, Nested];
  const inner = new Output();
  mergeMeta(inner, b.inner, m.inner, t.inner, eol, `${key}.`);
  const wrap = (s: string): string => indented(s, m.indent);
  const open = m.open === b.open ? t.open : m.open;
  const [bv, mv, tv] = [base, mine, theirs].map(
    (e) => (e?.value ?? {}) as Props,
  ) as [Props, Props, Props];
  const expected = (side: Props): Props => {
    const want: Props = {};
    for (const k of new Set([...Object.keys(mv), ...Object.keys(tv)])) {
      const [x, y, z] = [own(bv, k), own(mv, k), own(tv, k)];
      const v = equal(y, x) ? z : equal(z, x) || equal(y, z) ? y : own(side, k);
      if (v !== undefined) put(want, k, v);
    }
    return want;
  };
  const holds = (body: string, side: Props): boolean => {
    try {
      return equal(
        own(readProps(open + wrap(body)), key) ?? {},
        expected(side),
      );
    } catch {
      return false;
    }
  };
  const other = settle(
    { text: inner.text, conflicts: inner.conflicts },
    'theirs',
  );
  if (!holds(inner.text, mv) || !holds(other, tv)) return false;
  out.add(open);
  let at = 0;
  for (const c of inner.conflicts) {
    out.add(wrap(inner.text.slice(at, c.start)));
    out.conflict('meta', wrap(c.base), wrap(c.mine), wrap(c.theirs), c.key);
    at = c.end;
  }
  out.add(wrap(inner.text.slice(at)));
  return true;
}

function mergeMeta(
  out: Output,
  base: Entries,
  mine: Entries,
  theirs: Entries,
  eol: string,
  prefix = '',
): void {
  const index = (e: Entries): Map<string, Entry> =>
    new Map(e.entries.map((x) => [x.key, x]));
  const [b, m, t] = [index(base), index(mine), index(theirs)];
  const order = mine.entries.map((e) => e.key);
  // Keys only the base or theirs has go after the key before them.
  for (const list of [base.entries, theirs.entries])
    list.forEach((e, i) => {
      if (order.includes(e.key)) return;
      const prev = list
        .slice(0, i)
        .reverse()
        .find((x) => order.includes(x.key));
      let at = prev ? order.indexOf(prev.key) + 1 : 0;
      // Keys both sides added keep mine's first.
      if (!b.has(e.key))
        while (at < order.length && !b.has(order[at]!) && !t.has(order[at]!))
          at++;
      order.splice(at, 0, e.key);
    });
  out.add(mine.lead === base.lead ? theirs.lead : mine.lead);
  const eq = (x?: Entry, y?: Entry): boolean =>
    x && y ? equal(x.value, y.value) : x === y;
  for (const k of order) {
    const [x, y, z] = [b.get(k), m.get(k), t.get(k)];
    if (eq(y, x)) out.add(z?.text ?? '');
    else if (eq(z, x) || eq(y, z)) out.add(y?.text ?? '');
    else if (
      !(
        (k === 'state' || k === 'data') &&
        !prefix &&
        y &&
        z &&
        mergeState(out, x, y, z, eol)
      )
    )
      out.conflict(
        'meta',
        x?.text ?? '',
        y?.text ?? '',
        z?.text ?? '',
        prefix + k,
      );
  }
}

const done = (o: Output): Merged => ({ text: o.text, conflicts: o.conflicts });

export function mergeDoc(base: string, mine: string, theirs: string): Merged {
  const docs = [parse(base), parse(mine), parse(theirs)] as const;
  if (docs.some((d) => d.readOnly)) return whole(base, mine, theirs);
  const eol = eolOf(mine || theirs || base);
  const heads = docs.map(headOf);
  const raw = heads.map((h) => (h ? h.open + h.inner + h.close : ''));
  const out = new Output();
  const [rb, rm, rt] = raw as [string, string, string];
  let head = true;
  if (rm === rb || rt === rb || rm === rt) {
    const pick = rm === rb ? rt : rm;
    if (pick) out.add(pick + eol);
    else head = false;
  } else {
    const parts = heads.map((h) => splitEntries(h?.inner ?? '', eol));
    const [b, m, t] = parts;
    const frame = heads[1] ?? heads[2] ?? heads[0]!;
    if (b && m && t) {
      const inner = new Output();
      mergeMeta(inner, b, m, t, eol);
      if (!inner.text.trim() && !inner.conflicts.length) head = false;
      else {
        out.add(frame.open);
        for (const c of inner.conflicts)
          out.conflicts.push({
            ...c,
            start: c.start + out.text.length,
            end: c.end + out.text.length,
          });
        out.add(inner.text + frame.close + eol);
      }
    } else {
      out.add(frame.open);
      mergeLines(
        out,
        heads[0]?.inner ?? '',
        heads[1]?.inner ?? '',
        heads[2]?.inner ?? '',
        'meta',
      );
      out.add(frame.close + eol);
    }
  }
  const bodies = docs.map(bodyOf) as [Body, Body, Body];
  if (head && !docs[1].head && bodies[1].chunks.length && !bodies[1].lead)
    bodies[1].lead = bodies[2].lead || bodies[0].lead;
  mergeBody(out, ...bodies, eol);
  return done(out);
}

/**
 * Merges two edited versions of `base`. Documents merge per frontmatter key,
 * per variable in `state`, and per top-level block, then per line inside a block both sides changed.
 * Whiteboards merge per element, and JSON and YAML mappings per key.
 */
export function merge(
  base: string,
  mine: string,
  theirs: string,
  options: MergeOptions = {},
): Merged {
  if (mine === theirs || theirs === base) return { text: mine, conflicts: [] };
  if (mine === base) return { text: theirs, conflicts: [] };
  const typed = mergeTyped(options.path, base, mine, theirs);
  if (typed) return typed;
  const kind = options.path === undefined ? 'document' : kindOf(options.path);
  if (isMarkdown(kind)) return mergeDoc(base, mine, theirs);
  if (kind === 'whiteboard') return mergeBoards(base, mine, theirs);
  if (kind === 'image' || kind === 'video') return whole(base, mine, theirs);
  if (kind === 'data') {
    const lang = encodingOf(options.path!) === 'json' ? 'json' : 'yaml';
    const merged = mergeData(base, mine, theirs, lang);
    if (merged) return merged;
  }
  const out = new Output();
  mergeLines(out, base, mine, theirs, 'lines');
  return done(out);
}

/** Settles conflicts. `choose` picks a side or supplies text for each. */
export function settle(
  merged: Merged,
  choose: 'mine' | 'theirs' | 'base' | ((c: Conflict, index: number) => string),
  options: MergeOptions = {},
): string {
  const pick = (c: Conflict, i: number): string =>
    typeof choose === 'function' ? choose(c, i) : c[choose];
  if (merged.conflicts[0]?.kind === 'element') {
    const chosen = new Map<string, string>();
    merged.conflicts.forEach((c, i) => {
      const text = pick(c, i);
      if (text !== c.mine) chosen.set(c.key!, text);
    });
    return settleBoard(merged.text, chosen);
  }
  if (merged.conflicts[0]?.kind === 'key') {
    const chosen = new Map<string, string>();
    merged.conflicts.forEach((c, i) => {
      const text = pick(c, i);
      if (text !== c.mine) chosen.set(c.key!, text);
    });
    if (merged.conflicts[0].key?.startsWith('/'))
      return settlePointers(merged.text, chosen, options.path);
    return settleData(merged.text, chosen);
  }
  let out = '';
  let at = 0;
  merged.conflicts.forEach((c, i) => {
    const text = pick(c, i);
    out += merged.text.slice(at, c.start);
    at = c.end;
    if (c.kind === 'block' && !text) {
      // Dropping a whole block also drops one of the gaps around it.
      const next = merged.conflicts[i + 1]?.start ?? merged.text.length;
      const gap = /^(?:[ \t]*(?:\r\n|\r|\n))*/u.exec(
        merged.text.slice(at, next),
      )![0];
      if (at + gap.length < merged.text.length) at += gap.length;
      else out = out.replace(/(?:[ \t]*(?:\r\n|\r|\n))+$/u, '');
      return;
    }
    out += text;
  });
  return out + merged.text.slice(at);
}
