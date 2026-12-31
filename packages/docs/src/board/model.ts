// What a whiteboard holds beyond a drawing, and how two people's edits to
// one whiteboard combine.
import { wholeFile, type Conflict, type Merged } from '../conflict.js';
import { kindOf } from '../files.js';
import { DocError, type Json, type Props } from '../types.js';
import { follower, type Moves } from '../moves.js';
import type { Block } from '../parse.js';
import { resolveRef, splitRef } from '../refs.js';
import type { Tree } from '../tree.js';

/** An Excalidraw element, or any other loose JSON object in a board. */
export type BoardElement = { [key: string]: any };

export interface Board {
  type?: string;
  version?: number;
  source?: string;
  elements: BoardElement[];
  appState?: BoardElement;
  files?: Record<string, BoardElement>;
  [key: string]: unknown;
}

type Obj = BoardElement;

/** Another file shown on a whiteboard. */
export interface BoardEmbed {
  /** A reference from the whiteboard's folder, optionally with `#section`. */
  of: string;
  /** Passed to a widget. */
  props: Props;
}

export const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const num = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

export const MAX_EMBED_REF = 1000;
export const MAX_EMBED_PROPS = 8000;
export const MAX_EMBEDS = 200;

/** The look of a card. Its content covers the inside. */
export const CARD = {
  strokeColor: '#d4d4d8',
  backgroundColor: '#ffffff',
  fillStyle: 'solid',
  strokeWidth: 1,
  roughness: 0,
  roundness: { type: 3 },
};

/** Whether a reference can name a file in the tree. */
export function isFileRef(ref: unknown): ref is string {
  if (
    typeof ref !== 'string' ||
    ref.length > MAX_EMBED_REF ||
    /[\n\r]/u.test(ref)
  )
    return false;
  const t = resolveRef('', ref);
  return (
    (t.type === 'local' || (t.type === 'invalid' && t.reason === 'outside')) &&
    splitRef(ref).path !== ''
  );
}

/** The block an element holds, known or not. */
export function blockIn(e: Obj | null | undefined): Block | undefined {
  if (!e || e.type !== 'embeddable') return undefined;
  const b = isObj(e.customData) ? e.customData.block : undefined;
  if (!isObj(b) || typeof b.name !== 'string' || !b.name || !isObj(b.props))
    return undefined;
  return {
    name: b.name,
    ...(typeof b.id === 'string' && b.id ? { id: b.id } : {}),
    ...(typeof b.label === 'string' && b.label ? { label: b.label } : {}),
    props: b.props as Props,
    ...(typeof b.body === 'string' ? { body: b.body } : {}),
  };
}

/** The file an element shows. Other embeddables are web pages. */
export function embedIn(e: Obj | null | undefined): BoardEmbed | undefined {
  const block = blockIn(e);
  if (block?.name !== 'Embed') return undefined;
  const { of, ...props } = block.props;
  return isFileRef(of) ? { of: of.trim(), props } : undefined;
}

/** The fields that make an embeddable show a file. */
export function embedFields(
  of: string,
  props: Record<string, Json> = {},
  customData?: unknown,
): { link: string; customData: Obj } {
  const data = isObj(customData) ? customData : {};
  const was =
    isObj(data.block) && data.block.name === 'Embed' ? data.block : {};
  return {
    link: of,
    customData: {
      ...data,
      block: { ...was, name: 'Embed', props: { ...props, of } },
    },
  };
}

/** A card's size when none is given. `media` is an image's pixel size. */
export function cardSize(
  of: string,
  media?: { width: number; height: number },
): [number, number] {
  const { path, hash } = splitRef(of);
  switch (kindOf(path)) {
    case 'image': {
      const ratio =
        media && media.width > 0 && media.height > 0
          ? media.height / media.width
          : 0.625;
      const width = ratio > 1.4 ? 320 : 480;
      return [width, Math.round(Math.min(720, Math.max(120, width * ratio)))];
    }
    case 'video':
      return [560, 350];
    case 'html':
      return [800, 600];
    case 'widget':
      return [480, 420];
    case 'whiteboard':
      return [560, 400];
    default:
      return [440, hash ? 320 : 420];
  }
}

export function readBoard(text: string): Board | undefined {
  try {
    const d = JSON.parse(text) as unknown;
    return isObj(d) && Array.isArray(d.elements) ? (d as Board) : undefined;
  } catch {
    return undefined;
  }
}

/** Reads a stored whiteboard. */
export function parseBoard(text: string): Board {
  const d = readBoard(text);
  if (!d)
    throw new DocError(
      'invalid',
      'Whiteboard: expected JSON with an elements list',
    );
  return d;
}

export const writeBoard = (d: Board): string =>
  `${JSON.stringify(d, null, 2)}\n`;
const write = writeBoard;

export const live = (d: Board): Obj[] =>
  d.elements.filter((e) => isObj(e) && !e.isDeleted);

export interface BoardRef {
  /** The id of the element that holds it. */
  id: string;
  ref: string;
}

/** Every file reference on a whiteboard. */
export function boardRefs(board: Board | string): BoardRef[] {
  if (typeof board === 'string' && !board.includes('"customData"')) return [];
  const d = typeof board === 'string' ? readBoard(board) : board;
  if (!d) return [];
  return live(d).flatMap((e) => {
    const shown = embedIn(e);
    return shown ? [{ id: String(e.id), ref: shown.of }] : [];
  });
}

/** Replaces references on a whiteboard. */
export function relinkBoard(
  text: string,
  to: (ref: BoardRef) => string | undefined,
): string {
  const d = readBoard(text);
  if (!d) return text;
  let changed = false;
  for (const e of live(d)) {
    const was = embedIn(e);
    const next = was && to({ id: String(e.id), ref: was.of });
    if (!was || !next || next === was.of) continue;
    Object.assign(e, embedFields(next, was.props, e.customData));
    bump(e, e);
    changed = true;
  }
  return changed ? write(d) : text;
}

/** Rewrites references on the whiteboard at `from` after files move. */
export function followBoardMoves(
  text: string,
  from: string,
  moves: Moves,
  options: { tree?: Tree } = {},
): string {
  const follow = follower(from, moves, options.tree);
  return relinkBoard(text, ({ ref }) => follow(ref, { plain: true }));
}

// ---- Placing ----

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export function boxOf(e: Obj): Box {
  const x = num(e.x) ? e.x : 0;
  const y = num(e.y) ? e.y : 0;
  if (Array.isArray(e.points) && e.points.length) {
    const xs = e.points.map((p: number[]) => x + (p[0] ?? 0));
    const ys = e.points.map((p: number[]) => y + (p[1] ?? 0));
    const left = Math.min(...xs);
    const top = Math.min(...ys);
    return {
      x: left,
      y: top,
      width: Math.max(...xs) - left,
      height: Math.max(...ys) - top,
    };
  }
  return {
    x,
    y,
    width: num(e.width) ? e.width : 0,
    height: num(e.height) ? e.height : 0,
  };
}

const SPACE = 60;
const ROW = 1800;

/**
 * A free spot for a new box: beside the last one placed, or under
 * everything once that row is full.
 */
export function freeSpot(
  taken: Obj[],
  width: number,
  height: number,
  within?: Obj,
): [number, number] {
  const boxes = taken
    .filter((e) => !e.isDeleted && !e.containerId && e !== within)
    .filter((e) => !within || e.frameId === within.id)
    .map(boxOf);
  const edge = within ? boxOf(within) : undefined;
  if (!boxes.length)
    return edge ? [edge.x + SPACE / 2, edge.y + SPACE / 2] : [0, 0];
  const left = edge ? edge.x + SPACE / 2 : Math.min(...boxes.map((b) => b.x));
  const limit = edge ? edge.x + edge.width - SPACE / 2 : left + ROW;
  const free = (x: number, y: number): boolean =>
    boxes.every(
      (b) =>
        x + width + SPACE / 2 <= b.x ||
        b.x + b.width + SPACE / 2 <= x ||
        y + height + SPACE / 2 <= b.y ||
        b.y + b.height + SPACE / 2 <= y,
    );
  const last = boxes.at(-1)!;
  const beside = last.x + last.width + SPACE;
  if (beside + width <= limit && free(beside, last.y))
    return [Math.round(beside), Math.round(last.y)];
  const bottom = Math.max(...boxes.map((b) => b.y + b.height));
  return [Math.round(left), Math.round(bottom + SPACE)];
}

// ---- Merging ----

const NOISE = new Set([
  'version',
  'versionNonce',
  'updated',
  'index',
  'seed',
  'boundElements',
  'isDeleted',
]);
const PLACE = [
  'x',
  'y',
  'width',
  'height',
  'angle',
  'points',
  'startBinding',
  'endBinding',
  'elbowed',
  'fixedSegments',
  'startIsSpecial',
  'endIsSpecial',
  'lastCommittedPoint',
  'frameId',
  'groupIds',
  'crop',
  'scale',
];
const WORDS = [
  'originalText',
  'text',
  'name',
  'customData',
  'link',
  'fileId',
  'fontSize',
  'fontFamily',
  'lineHeight',
  'textAlign',
  'verticalAlign',
  'autoResize',
  'containerId',
];
/** What a person wrote or chose. Two different edits to these conflict. */
const MEANING = new Set([
  'originalText',
  'name',
  'customData',
  'link',
  'fileId',
]);

const GROUP = new Map<string, string>([
  ...PLACE.map((k): [string, string] => [k, 'place']),
  ...WORDS.map((k): [string, string] => [k, 'words']),
]);

function canon(v: unknown): string {
  if (v === undefined || v === null) return 'null';
  if (typeof v === 'number') return String(Math.round(v * 10) / 10);
  if (Array.isArray(v))
    return v.length ? `[${v.map(canon).join(',')}]` : 'null';
  if (isObj(v)) {
    const keys = Object.keys(v)
      .filter((k) => canon(v[k]) !== 'null')
      .sort();
    return keys.length
      ? `{${keys.map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}`
      : 'null';
  }
  return JSON.stringify(v);
}
const same = (a: unknown, b: unknown): boolean =>
  a === b || canon(a) === canon(b);

const groupsOf = (...all: Obj[]): Map<string, string[]> => {
  const out = new Map<string, string[]>();
  for (const k of new Set(all.flatMap((e) => Object.keys(e)))) {
    if (NOISE.has(k) || k === 'id') continue;
    const g = GROUP.get(k) ?? k;
    out.set(g, [...(out.get(g) ?? []), k]);
  }
  return out;
};

/** The keys that say whether a group changed. */
function telling(e: Obj, group: string, keys: string[]): string[] {
  if (group !== 'words' || e.type !== 'text') return keys;
  // Wrapping follows from the words and the width.
  return keys.filter((k) => k !== 'text' && k !== 'lineHeight');
}
/** Values Excalidraw fills in when it opens a drawing. */
function valueOf(e: Obj, k: string): unknown {
  const v = e[k];
  if (k === 'link' && blockIn(e)) return null;
  if (k === 'originalText' && e.type === 'text') return v || e.text;
  if (k === 'autoResize' && e.type === 'text') return v ?? true;
  if (k === 'endArrowhead' && e.type === 'arrow' && v === undefined)
    return 'arrow';
  if ((k === 'locked' || k === 'elbowed' || k === 'angle') && !v) return null;
  return v;
}
const differs = (a: Obj, b: Obj, keys: string[]): boolean =>
  keys.some((k) => !same(valueOf(a, k), valueOf(b, k)));

function changed(a: Obj, b: Obj): boolean {
  for (const [g, keys] of groupsOf(a, b))
    if (differs(a, b, telling(a, g, keys))) return true;
  return false;
}

/** What differs between two versions of an element, ignoring bookkeeping. */
export function changesIn(a: Obj, b: Obj): { group: string; keys: string[] }[] {
  const out: { group: string; keys: string[] }[] = [];
  for (const [group, keys] of groupsOf(a, b)) {
    const tell = telling(a, group, keys).filter((k) => differs(a, b, [k]));
    if (tell.length) out.push({ group, keys: tell });
  }
  return out;
}

/** Marks an element changed. Derived from its inputs, so merges repeat. */
export function bump(e: Obj, ...from: Obj[]): void {
  const most = (k: string): number =>
    Math.max(0, ...from.map((f) => (num(f[k]) ? f[k] : 0)));
  e.version = most('version') + 1;
  e.updated = most('updated');
  const { versionNonce: _, ...rest } = e;
  let h = 0x811c9dc5;
  const s = JSON.stringify(rest);
  for (let i = 0; i < s.length; i++)
    h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
  e.versionNonce = h >>> 1 || 1;
}

export const ends = (e: Obj): string[] =>
  [e.startBinding?.elementId, e.endBinding?.elementId].filter(
    (id): id is string => typeof id === 'string',
  );

/**
 * Combines two sets of edits made to `base`, element by element. Where both
 * moved or restyled one element, `mine` wins. Where both rewrote its words,
 * that is a conflict. A deletion wins over a move.
 */
export function mergeBoards(
  base: string,
  mine: string,
  theirs: string,
): Merged {
  return combine(base, mine, theirs, false);
}

/** Like `mergeBoards`, but two different moves of one element conflict. */
export const mergeBoardsStrictly = (
  base: string,
  mine: string,
  theirs: string,
): Merged => combine(base, mine, theirs, true);

function combine(
  base: string,
  mine: string,
  theirs: string,
  strict: boolean,
): Merged {
  if (mine === theirs || theirs === base) return { text: mine, conflicts: [] };
  if (mine === base) return { text: theirs, conflicts: [] };
  const [b, m, t] = [readBoard(base), readBoard(mine), readBoard(theirs)];
  if (!b || !m || !t) return wholeFile(base, mine, theirs);
  const index = (d: Board): Map<string, Obj> =>
    new Map(live(d).map((e) => [String(e.id), e]));
  const [B, M, T] = [index(b), index(m), index(t)];
  const conflicts = new Map<string, [Obj?, Obj?, Obj?]>();
  const shifted = new Set<string>();
  const movedByBoth = (id: string): boolean => {
    const [x, y, z] = [B.get(id), M.get(id), T.get(id)];
    return Boolean(x && y && z && differs(x, y, PLACE) && differs(x, z, PLACE));
  };
  const out = new Map<string, Obj>();
  /** Whose geometry each element took. */
  const placed = new Map<string, 'mine' | 'theirs'>();

  for (const id of new Set([...T.keys(), ...M.keys()])) {
    const was = B.get(id);
    const a = M.get(id);
    const o = T.get(id);
    if (!was) {
      if (a && o && changed(a, o)) conflicts.set(id, [undefined, a, o]);
      out.set(id, (a ?? o)!);
      placed.set(id, a ? 'mine' : 'theirs');
      continue;
    }
    if (!a || !o) {
      const kept = a ?? o;
      if (!kept) continue;
      const keys = [...MEANING];
      if (differs(was, kept, keys)) {
        // A label can't outlive its shape, so the shape is what's in dispute.
        const side = a ? M : T;
        const box = kept.containerId as string | undefined;
        const key = box && side.has(box) && !(a ? T : M).has(box) ? box : id;
        conflicts.set(key, [B.get(key), M.get(key), T.get(key)]);
        if (a)
          for (const k of [key, id]) {
            out.set(k, M.get(k)!);
            placed.set(k, 'mine');
          }
      }
      continue;
    }
    const next: Obj = { ...o };
    let mixed = false;
    let tookMine = false;
    let tookTheirs = false;
    for (const [g, keys] of groupsOf(was, a, o)) {
      const tell = telling(was, g, keys);
      const mineDid = differs(was, a, tell);
      const theirsDid = differs(was, o, tell);
      if (mineDid && theirsDid && g === 'words' && differs(a, o, [...MEANING]))
        conflicts.set(id, [was, a, o]);
      if (
        strict &&
        mineDid &&
        theirsDid &&
        g === 'place' &&
        differs(a, o, tell) &&
        !was.containerId &&
        !(was.type === 'arrow' && ends(was).some(movedByBoth))
      ) {
        conflicts.set(id, [was, a, o]);
        shifted.add(id);
      }
      if (theirsDid && !mineDid) tookTheirs = true;
      if (g === 'place')
        placed.set(id, mineDid ? 'mine' : theirsDid ? 'theirs' : 'mine');
      if (!mineDid && theirsDid) continue;
      if (mineDid) tookMine = true;
      for (const k of keys) {
        if (!same(a[k], o[k])) mixed = true;
        if (k in a) next[k] = a[k];
        else delete next[k];
      }
    }
    if (!tookTheirs) out.set(id, a);
    else if (!tookMine || !mixed) out.set(id, o);
    else {
      const joined = { ...next };
      bump(joined, a, o);
      out.set(id, joined);
    }
  }

  // A bound arrow and a label follow the shape they belong to.
  const follow = (id: string, owner: string | undefined): void => {
    const e = out.get(id);
    const side = owner && placed.get(owner);
    if (!e || !side) return;
    const from = (side === 'mine' ? M : T).get(id);
    if (!from || !differs(e, from, PLACE)) return;
    const next: Obj = { ...e };
    for (const k of PLACE) {
      if (k === 'frameId' || k === 'groupIds') continue;
      if (k in from) next[k] = from[k];
      else delete next[k];
    }
    bump(next, e, from);
    out.set(id, next);
    placed.set(id, side);
  };
  const movedBy = (id: string): boolean => {
    const was = B.get(id);
    const e = out.get(id);
    return Boolean(was && e && differs(was, e, PLACE));
  };
  for (const [id, e] of out)
    if (e.type === 'arrow' && B.has(id)) follow(id, ends(e).find(movedBy));
  for (const [id, e] of out)
    if (e.containerId && B.has(id) && movedBy(e.containerId))
      follow(id, e.containerId);

  // Order follows whichever side rearranged things.
  const shared = (d: Map<string, Obj>): string[] =>
    [...d.keys()].filter((id) => B.has(id) && M.has(id) && T.has(id));
  const reordered = !same(shared(B), shared(M));
  const [lead, other] = reordered ? [M, T] : [T, M];
  const order = [...lead.keys()].filter((id) => out.has(id));
  const have = new Set(order);
  let after = -1;
  for (const id of other.keys()) {
    if (!out.has(id)) continue;
    if (have.has(id)) after = order.indexOf(id);
    else {
      order.splice(++after, 0, id);
      have.add(id);
    }
  }

  const tidy = repair(order, out);

  const appState: Obj = { ...t.appState };
  for (const [k, v] of Object.entries(m.appState ?? {}))
    if (!same(v, b.appState?.[k]) || !(k in appState)) appState[k] = v;
  const files: Record<string, Obj> = {};
  for (const e of tidy) {
    if (e.type !== 'image' || !e.fileId) continue;
    const f = m.files?.[e.fileId] ?? t.files?.[e.fileId];
    if (f) files[e.fileId] = f;
  }
  const text = write({ ...t, ...m, elements: tidy, appState, files });
  return {
    text,
    conflicts: [...conflicts].map(
      ([key, [x, y, z]]): Conflict => ({
        kind: 'element',
        key,
        start: 0,
        end: text.length,
        base: pack(x, B, !y || !z || shifted.has(key)),
        mine: pack(y, M, !z || shifted.has(key)),
        theirs: pack(z, T, !y || shifted.has(key)),
      }),
    ),
  };
}

/**
 * A conflict's element as JSON. A shape that one side deleted carries its
 * label in `label`, so choosing that side restores both.
 */
const pack = (
  e: Obj | undefined,
  side: Map<string, Obj>,
  whole: boolean,
): string => {
  if (!e) return '';
  if (!whole) return JSON.stringify(e);
  const label = [...side.values()].find((x) => x.containerId === e.id);
  return JSON.stringify(label ? { ...e, label } : e);
};

/** Puts chosen elements into a merged whiteboard. '' removes one. */
export function settleBoard(text: string, chosen: Map<string, string>): string {
  const d = readBoard(text);
  if (!d || !chosen.size) return text;
  const out = new Map(live(d).map((e) => [String(e.id), e]));
  for (const [id, json] of chosen) {
    if (!json) {
      out.delete(id);
      continue;
    }
    const e = JSON.parse(json) as unknown;
    if (!isObj(e))
      throw new DocError('invalid', `Whiteboard: ${id} must be an element`);
    const { label, ...rest } = e;
    const next: Obj = { ...rest, id };
    bump(next, rest, out.get(id) ?? {});
    out.set(id, next);
    if (isObj(label)) out.set(String(label.id), { ...label, containerId: id });
  }
  return write({ ...d, elements: repair([...out.keys()], out) });
}

export function repair(order: string[], out: Map<string, Obj>): Obj[] {
  // Drop labels of removed shapes and mend what pointed at them.
  for (const [id, e] of out)
    if (e.containerId && !out.has(e.containerId)) out.delete(id);
  const bound = new Map<string, Obj[]>();
  const tie = (to: string, type: string, id: string): void => {
    bound.set(to, [...(bound.get(to) ?? []), { type, id }]);
  };
  const fixed = new Map<string, Obj>();
  for (const id of order) {
    const e = out.get(id);
    if (!e) continue;
    let next = e;
    const edit = (): Obj => (next === e ? (next = { ...e }) : next);
    if (e.frameId && !out.has(e.frameId)) edit().frameId = null;
    for (const k of ['startBinding', 'endBinding']) {
      const to = e[k]?.elementId;
      if (typeof to !== 'string') continue;
      if (out.has(to)) tie(to, 'arrow', id);
      else edit()[k] = null;
    }
    if (e.containerId) tie(e.containerId, 'text', id);
    fixed.set(id, next);
  }
  const elements = [...fixed].map(([id, e]) => {
    const want = bound.get(id) ?? [];
    const had: Obj[] = Array.isArray(e.boundElements) ? e.boundElements : [];
    const ids = (l: Obj[]): string[] => l.map((x) => String(x?.id)).sort();
    const stale = !same(ids(want), ids(had));
    if (!stale && e === out.get(id)) return e;
    const next = stale ? { ...e, boundElements: want } : e;
    bump(next, e);
    return next;
  });
  const idx = elements.map((e) => e.index).filter((i) => i != null);
  return idx.every((i, n) => n === 0 || idx[n - 1] < i)
    ? elements
    : elements.map((e) => ({ ...e, index: null }));
}
