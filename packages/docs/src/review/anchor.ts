// Anchors remember a place in a file so it can be found after edits.
import { isMarkdown } from '../files.js';
import { sections } from '../outline.js';
import { blocksOf, parse, textOf } from '../parse.js';
import { handled } from '../typed/index.js';
import type { Span } from '../types.js';
import { readSide, thingName } from './board.js';
import { keyPath, readData, spansOf } from './data.js';
import { kindFor, langOf } from './diff.js';
import { bodyStart } from './doc.js';
import type { Author, ReviewOptions } from './types.js';
import { bag, likeness } from './words.js';

/** A place in a file: an id, a quoted passage with its surroundings, or both. */
export interface Anchor {
  /** A section, block, element, or key. */
  at?: string;
  quote?: string;
  prefix?: string;
  suffix?: string;
}

export interface Comment {
  id: string;
  by: Author;
  text: string;
  at: number;
}

export interface Thread {
  id: string;
  file?: string;
  anchor?: Anchor;
  comments: Comment[];
  resolved?: boolean;
}

export interface Location {
  at?: string;
  span?: Span;
}

const CONTEXT = 32;
const MAX_QUOTE = 1000;
const MAX_HITS = 500;
const MAX_SOURCE = 2_000_000;
const MAX_DOC = 400_000;

interface Place {
  at: string;
  span?: Span;
  /** The text that names this place. */
  title: string;
}

interface View {
  /** Where searchable text starts. */
  from: number;
  searchable: boolean;
  find(at: string): Place | undefined;
  /** The innermost place holding a span. */
  around(span: Span): Place | undefined;
  places?: Place[];
}

function viewOf(source: string, o: ReviewOptions): View {
  const kind = kindFor(o);
  const none: View = {
    from: 0,
    searchable: true,
    find: () => undefined,
    around: () => undefined,
  };
  if (kind === 'whiteboard') {
    const side = readSide(source);
    const place = (id: string): Place | undefined => {
      const el = side?.all.get(id);
      if (!side || !el) return undefined;
      const owner = side.things.has(id) ? id : String(el.containerId);
      const t = side.things.get(owner);
      return t
        ? { at: owner, title: t.words || (thingName(t) ?? '') }
        : undefined;
    };
    return { from: 0, searchable: false, find: place, around: () => undefined };
  }
  const typed = source.length <= MAX_SOURCE ? handled(o.path, source) : undefined;
  if (typed && !typed.f.doc) {
    const named = new Map(
      typed.a.describe(typed.f).sections.map((s) => [s.id, { at: s.id, title: s.title }]),
    );
    return {
      from: 0,
      searchable: false,
      places: [...named.values()],
      find: (at) => named.get(at),
      around: () => undefined,
    };
  }
  if (source.length > MAX_DOC) return none;
  let places: Place[] = [];
  let from = 0;
  if (isMarkdown(kind)) {
    const doc = parse(source);
    from = bodyStart(doc);
    places = sections(doc).map((s) => {
      const end = s.start + source.slice(s.start, s.end).trimEnd().length;
      return { at: s.id, span: { start: s.start, end }, title: s.title };
    });
    const ids = new Set(places.map((p) => p.at));
    for (const b of blocksOf(doc.children))
      if (b.id && !ids.has(b.id)) {
        ids.add(b.id);
        places.push({
          at: b.id,
          span: { start: b.start, end: b.end },
          title: (b.label ?? textOf(b)).trim() || source.slice(b.start, b.end),
        });
      }
  } else if (kind === 'data') {
    const d = readData(source, langOf(o.path!));
    if (d)
      places = [...spansOf(d)].map(([k, span]) => ({
        at: keyPath(JSON.parse(k) as string[]),
        span,
        title: source.slice(span.start, span.end),
      }));
  }
  const byId = new Map(places.map((p) => [p.at, p]));
  return {
    from,
    places,
    searchable: true,
    find: (at) => byId.get(at),
    around: (s) => {
      let best: Place | undefined;
      for (const p of places)
        if (
          p.span!.start <= s.start &&
          s.end <= p.span!.end &&
          (!best ||
            p.span!.end - p.span!.start <= best.span!.end - best.span!.start)
        )
          best = p;
      return best;
    },
  };
}

const located = (p: Place): Location => ({
  at: p.at,
  ...(p.span ? { span: p.span } : {}),
});
const cut = (s: string): string =>
  s.length > MAX_QUOTE ? s.slice(0, MAX_QUOTE) : s;

function passage(source: string, view: View, span: Span): Anchor {
  let start = Math.max(0, Math.min(source.length, span.start));
  let end = Math.max(start, Math.min(source.length, span.end));
  while (start < end && /\s/u.test(source[start]!)) start++;
  while (end > start && /\s/u.test(source[end - 1]!)) end--;
  const place = view.around({ start, end });
  if (place && place.span!.start === start && place.span!.end === end)
    return whole(place);
  end = Math.min(end, start + MAX_QUOTE);
  const lo = Math.min(view.from, start);
  return {
    ...(place ? { at: place.at } : {}),
    quote: source.slice(start, end),
    prefix: source.slice(Math.max(lo, start - CONTEXT), start),
    suffix: source.slice(end, end + CONTEXT),
  };
}

const whole = (p: Place): Anchor => ({
  at: p.at,
  ...(p.title ? { quote: cut(p.title) } : {}),
});

/**
 * An anchor for a passage, or for a section, block, element, or key by id.
 * Text that isn't an id is taken as a passage to find.
 */
export function anchorFor(
  source: string,
  target: Span | string,
  o: ReviewOptions = {},
): Anchor {
  const view = viewOf(source, o);
  if (typeof target !== 'string')
    return view.searchable ? passage(source, view, target) : {};
  const place = view.find(target);
  if (place) return whole(place);
  if (view.searchable && target.trim()) {
    const hit = find(source, view.from, { quote: target }, undefined);
    if (hit) return passage(source, view, hit);
  }
  return { at: target };
}

// ---- Finding ----

function shared(a: string, b: string, fromEnd: boolean): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (
    i < n &&
    (fromEnd ? a[a.length - 1 - i] === b[b.length - 1 - i] : a[i] === b[i])
  )
    i++;
  return i;
}

function context(src: string, s: Span, a: Anchor): [number, number] {
  const [p, q] = [a.prefix ?? '', a.suffix ?? ''];
  return [
    shared(p, src.slice(Math.max(0, s.start - p.length), s.start), true),
    shared(q, src.slice(s.end, s.end + q.length), false),
  ];
}

function best(
  src: string,
  hits: Span[],
  a: Anchor,
  within: Span | undefined,
): Span | undefined {
  let top: Span | undefined;
  let most = -1;
  for (const h of hits) {
    const [l, r] = context(src, h, a);
    const inside = within && within.start <= h.start && h.end <= within.end;
    const score = l + r + (inside ? CONTEXT * 2 : 0);
    if (score > most) [top, most] = [h, score];
  }
  return top;
}

function exact(src: string, from: number, q: string): Span[] {
  const out: Span[] = [];
  for (
    let i = src.indexOf(q, from);
    i >= 0 && out.length < MAX_HITS;
    i = src.indexOf(q, i + 1)
  )
    out.push({ start: i, end: i + q.length });
  return out;
}

/** Only letters and digits, lowercased, with where each came from. */
function loose(src: string, from = 0): { text: string; at: number[] } {
  let text = '';
  const at: number[] = [];
  const re = /\]\([^)\s]*\)|[\p{L}\p{N}]/gu;
  re.lastIndex = from;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    if (m[0][0] === ']') continue;
    const c = m[0].toLowerCase();
    text += c;
    for (let i = 0; i < c.length; i++) at.push(m.index);
  }
  return { text, at };
}

function find(
  src: string,
  from: number,
  a: Anchor,
  within: Span | undefined,
): Span | undefined {
  const q = a.quote!;
  let hits = exact(src, from, q);
  // A few characters turn up anywhere, so they need familiar surroundings.
  const room = (a.prefix ?? '').length + (a.suffix ?? '').length;
  if (q.length < 12 && room >= 12)
    hits = hits.filter((h) => {
      const [l, r] = context(src, h, a);
      return (
        l + r >= 8 ||
        (within !== undefined && within.start <= h.start && h.end <= within.end)
      );
    });
  if (hits.length) return best(src, hits, a, within);
  if (q.length < 12 && room >= 12 && src.includes(q)) return undefined;
  const [hay, needle] = [loose(src, from), loose(q).text];
  if (needle.length < 3) return undefined;
  const spans = exact(hay.text, 0, needle).map((h) => {
    const last = hay.at[h.end - 1]!;
    return {
      start: hay.at[h.start]!,
      end: last + String.fromCodePoint(src.codePointAt(last)!).length,
    };
  });
  return best(src, spans, a, within);
}

/** A passage that was itself edited, found by what surrounds it. */
function between(
  src: string,
  from: number,
  a: Anchor,
  within: Span | undefined,
): Span | undefined {
  const q = a.quote!;
  const edge = (s: string | undefined, end: boolean): string => {
    const t = s ?? '';
    return end ? t.slice(-16) : t.slice(0, 16);
  };
  const [p, s] = [edge(a.prefix, true), edge(a.suffix, false)];
  const want = bag(q);
  const limit = Math.min(q.length * 2 + 40, MAX_QUOTE * 2);
  let top: Span | undefined;
  let most = 0.5;
  const consider = (start: number, end: number, floor: number): void => {
    if (start < from || end <= start || end - start > limit) return;
    while (start < end && /\s/u.test(src[start]!)) start++;
    while (end > start && /\s/u.test(src[end - 1]!)) end--;
    if (end <= start) return;
    const like =
      likeness(want, bag(src.slice(start, end))) +
      (within && within.start <= start && end <= within.end ? 0.1 : 0);
    if (like >= floor && like > most) [top, most] = [{ start, end }, like];
  };
  if (p.trim().length >= 6 || s.trim().length >= 6) {
    const lefts =
      p.trim().length >= 6
        ? exact(src, from, p)
            .slice(0, 20)
            .map((h) => h.end)
        : a.prefix !== undefined && !a.prefix.trim()
          ? [from]
          : [];
    for (const l of lefts) {
      if (s.trim().length >= 6) {
        const r = src.indexOf(s, l);
        if (r >= 0) consider(l, r, 0.5);
      } else if (a.suffix !== undefined && !a.suffix.trim())
        consider(l, src.length, 0.5);
      consider(l, Math.min(src.length, l + q.length), 0.7);
    }
    if (s.trim().length >= 6)
      for (const h of exact(src, from, s).slice(0, 20))
        consider(Math.max(from, h.start - q.length), h.start, 0.7);
  }
  // Otherwise look for a similar paragraph.
  if (!top && q.length >= 20) {
    const [lo, hi] = within ? [within.start, within.end] : [from, src.length];
    const re = /[^\r\n]+(?:\r?\n[^\r\n]+)*/gu;
    re.lastIndex = lo;
    for (
      let n = 0, m = re.exec(src);
      m && m.index < hi && n < 2000;
      m = re.exec(src), n++
    )
      consider(m.index, m.index + m[0].length, 0.7);
  }
  return top;
}

/** Finds an anchor in the current source. `null` when its place is gone. */
export function locate(
  source: string,
  a: Anchor,
  o: ReviewOptions = {},
): Location | null {
  if (!a) return null;
  const kind = kindFor(o);
  if (kind !== 'whiteboard' && source.length > MAX_SOURCE) return null;
  const view = viewOf(source, o);
  const place = a.at !== undefined ? view.find(a.at) : undefined;
  if (!view.searchable || !a.quote?.trim())
    return place ? located(place) : null;
  const q = cut(a.quote);
  const names = (p: Place): boolean =>
    cut(p.title) === q ||
    (p.span !== undefined && cut(source.slice(p.span.start, p.span.end)) === q);
  // An anchor to a whole place carries no surroundings.
  if (a.at !== undefined && a.prefix === undefined && a.suffix === undefined) {
    if (place) {
      if (names(place)) return located(place);
      const inner = find(
        source.slice(0, place.span!.end),
        place.span!.start,
        { quote: q },
        undefined,
      );
      return inner ? { at: place.at, span: inner } : located(place);
    }
    const same = view.places?.find(names);
    if (same) return located(same);
  }
  const look = { ...a, quote: q };
  const from =
    a.prefix !== undefined &&
    exact(source, view.from, q).length === 0 &&
    source.includes(q)
      ? 0
      : view.from;
  const hit =
    find(source, from, look, place?.span) ??
    between(source, from, look, place?.span);
  if (!hit) return null;
  const now = view.around(hit);
  return { ...(now ? { at: now.at } : {}), span: hit };
}
