// Whiteboards, compared per element.
import { boardAnswers, choiceIn } from '../board/choice.js';
import { answered } from './answers.js';
import {
  blockIn,
  bump,
  changesIn,
  embedIn,
  ends,
  isObj,
  live,
  readBoard,
  repair,
  writeBoard,
  type Board,
  type BoardElement as El,
} from '../board/model.js';
import { labels, shorten } from '../board/short.js';
import { nameOf, stemOf } from '../files.js';
import { equal } from '../json.js';
import { splitRef } from '../refs.js';
import { order } from './data.js';
import { MAX_HUNKS } from './sequence.js';
import { draft } from './text.js';
import type { Draft, Plan, Say } from './types.js';
import { clip, counted, quoted, words } from './words.js';

const MAX_ELEMENTS = 5000;

/** Fields Excalidraw adds or recomputes on its own. */
const EXTRA = new Set([
  'baseline',
  'status',
  'created',
  'startIsSpecial',
  'endIsSpecial',
  'lastCommittedPoint',
  'fixedSegments',
]);
const TYPOGRAPHY = new Set([
  'fontSize',
  'fontFamily',
  'textAlign',
  'verticalAlign',
  'autoResize',
  'lineHeight',
]);

const NOUNS: Record<string, string> = {
  rectangle: 'box',
  ellipse: 'ellipse',
  diamond: 'diamond',
  arrow: 'arrow',
  line: 'line',
  text: 'text box',
  freedraw: 'drawing',
  image: 'image',
  frame: 'frame',
  magicframe: 'frame',
  embeddable: 'card',
};

interface Thing {
  id: string;
  el: El;
  label?: El;
  short: El;
  words: string;
}

interface Side {
  board: Board;
  all: Map<string, El>;
  things: Map<string, Thing>;
}

const str = (v: unknown): string => (typeof v === 'string' ? v : '');

export function readSide(text: string): Side | undefined {
  let board = readBoard(text);
  if (!board) {
    try {
      const v: unknown = JSON.parse(text);
      if (Array.isArray(v)) board = { elements: v };
    } catch {
      return undefined;
    }
  }
  if (!board || board.elements.length > MAX_ELEMENTS) return undefined;
  const list = live(board);
  const all = new Map(list.map((e) => [String(e.id), e]));
  if (
    all.size !== list.length ||
    list.some((e) => e.id === undefined || e.id === null)
  )
    return undefined;
  const held = labels(list);
  const things = new Map<string, Thing>();
  for (const short of shorten(board)) {
    const id = String(short.id);
    const el = all.get(id)!;
    const label = held.get(el.id);
    const said =
      str(short.label) || str(short.text) || str(short.name) || str(el.label);
    things.set(id, { id, el, short, words: said, ...(label ? { label } : {}) });
  }
  return { board, all, things };
}

/** What to call an element. */
export function thingName(t: Thing): string | undefined {
  if (t.words.trim()) return quoted(t.words);
  const option = choiceIn(t.el)?.label;
  if (option) return quoted(option);
  const shown = embedIn(t.el);
  const of = shown?.of ?? str(t.el.of);
  if (of) {
    const { path, hash } = splitRef(of);
    const n = clip(nameOf(stemOf(path)) || hash);
    if (n) return n;
  }
  const b = blockIn(t.el);
  return b?.label ? quoted(b.label) : undefined;
}

const frameOf = (t: Thing): string => str(t.el.frameId) || str(t.el.frame);
const frameName = (s: Side, id: string): string | undefined => {
  const n = id && s.things.get(id)?.words;
  return n && n.trim() ? clip(n, 60) : undefined;
};

function say(verb: string, t: Thing): Say {
  const name = thingName(t);
  return name
    ? { verb, name, many: 'element' }
    : { verb, noun: NOUNS[str(t.el.type)] ?? 'element', many: 'element' };
}

const source = (t: Thing | undefined): string =>
  t ? JSON.stringify(t.short) : '';

interface Delta {
  placed: boolean;
  reworded: boolean;
  restyled: boolean;
  edited: boolean;
  reframed: boolean;
}

function delta(a: Thing, b: Thing): Delta {
  const d: Delta = {
    placed: false,
    reworded: false,
    restyled: false,
    edited: false,
    reframed: false,
  };
  const look = (x: El, y: El, inner: boolean): void => {
    for (const { group, keys } of changesIn(x, y))
      for (const k of keys) {
        if (EXTRA.has(k)) continue;
        // Fields a newer Excalidraw fills in with their defaults.
        if (
          (x[k] === undefined || y[k] === undefined) &&
          (x[k] === false || y[k] === false)
        )
          continue;
        if (group === 'place') {
          if (inner) continue;
          if (k === 'frameId') d.reframed = true;
          else if (k === 'groupIds' || k === 'crop') d.edited = true;
          else if (
            (k === 'startBinding' || k === 'endBinding') &&
            x[k]?.elementId !== y[k]?.elementId
          )
            d.edited = true;
          else d.placed = true;
        } else if (
          k === 'originalText' ||
          k === 'name' ||
          k === 'text' ||
          k === 'label'
        )
          d.reworded = true;
        else if (group !== 'words' || TYPOGRAPHY.has(k)) {
          if (
            k === 'type' ||
            k === 'locked' ||
            k === 'of' ||
            k === 'props' ||
            k === 'start' ||
            k === 'end' ||
            k === 'frame' ||
            k === 'choice'
          )
            d.edited = true;
          else d.restyled = true;
        } else d.edited = true;
      }
  };
  look(a.el, b.el, false);
  if (a.label && b.label) look(a.label, b.label, true);
  else if (a.label || b.label) d.reworded = true;
  return d;
}

const any = (d: Delta): boolean =>
  d.placed || d.reworded || d.restyled || d.edited || d.reframed;
const onlyPlaced = (d: Delta): boolean =>
  d.placed && !d.reworded && !d.restyled && !d.edited && !d.reframed;

function withChosen(e: El, on: boolean): El {
  const { chosen: _, ...rest } = e.customData.choice as El;
  return {
    ...e,
    customData: {
      ...e.customData,
      choice: on ? { ...rest, chosen: true } : rest,
    },
  };
}

/** The group an element stays an option of across both versions. */
function stays(a: El | undefined, b: El | undefined): string | undefined {
  const g = choiceIn(a)?.group;
  return g !== undefined && g === choiceIn(b)?.group ? g : undefined;
}

export function boardPlan(before: string, after: string): Plan | undefined {
  const [A, B] = [readSide(before), readSide(after)];
  if (!A || !B) return undefined;
  const drafts: Draft[] = [];
  const covers = new Map<Draft, string[]>();
  const follows = new Map<string, string>();
  const deltas = new Map<string, Delta>();
  const ids = order([...B.things.keys()], [...A.things.keys()]);

  const asked = new Map<string, Draft>();
  const flipped = new Set<string>();
  for (const [id, b] of B.all) {
    const a = A.all.get(id);
    const g = stays(a, b);
    if (g && Boolean(choiceIn(a)!.chosen) !== Boolean(choiceIn(b)!.chosen))
      flipped.add(g);
  }
  if (flipped.size)
    for (const { now, draft: d } of answered(
      boardAnswers(A.board),
      boardAnswers(B.board).filter((q) => flipped.has(q.name)),
      (q) => {
        const t = q.at === undefined ? undefined : B.things.get(q.at);
        const section = t && frameName(B, frameOf(t));
        return section ? { section } : {};
      },
    )) {
      drafts.push(d);
      asked.set(now.name, d);
    }

  for (const id of ids) {
    const [a, b] = [A.things.get(id), B.things.get(id)];
    if (a && b) {
      const g = stays(a.el, b.el);
      const d =
        g && asked.has(g)
          ? delta(
              { ...a, el: withChosen(a.el, false) },
              { ...b, el: withChosen(b.el, false) },
            )
          : delta(a, b);
      if (any(d)) deltas.set(id, d);
    }
  }
  // An arrow that only followed what it connects belongs with that.
  for (const [id, d] of deltas) {
    const el = B.things.get(id)!.el;
    if (el.type !== 'arrow' || !onlyPlaced(d)) continue;
    const lead = ends(el).find((e) => {
      const o = deltas.get(e);
      return (
        o && (o.placed || o.reframed) && B.things.get(e)!.el.type !== 'arrow'
      );
    });
    if (lead) follows.set(id, lead);
  }
  const moved = [...deltas]
    .filter(([id, d]) => onlyPlaced(d) && !follows.has(id))
    .map(([id]) => id);
  const together = moved.length > 1 ? new Set(moved) : new Set<string>();
  const followers = (list: string[]): string[] => {
    const set = new Set(list);
    return [
      ...list,
      ...[...follows].filter(([, l]) => set.has(l)).map(([f]) => f),
    ];
  };

  const push = (d: Draft, list: string[]): void => {
    drafts.push(d);
    covers.set(d, followers(list));
  };
  const at = (t: Thing, s: Side) => {
    const section = frameName(s, frameOf(t));
    return { at: t.id, ...(section ? { section } : {}) };
  };

  let grouped = false;
  for (const id of ids) {
    const [a, b] = [A.things.get(id), B.things.get(id)];
    if (!a || !b) {
      const t = (b ?? a)!;
      push(
        draft(say(b ? 'Added' : 'Removed', t), {
          kind: b ? 'add' : 'del',
          scope: 'element',
          ...at(t, b ? B : A),
          before: source(a),
          after: source(b),
        }),
        [id],
      );
      continue;
    }
    const d = deltas.get(id);
    if (!d || follows.has(id)) continue;
    if (together.has(id)) {
      if (grouped) continue;
      grouped = true;
      const frames = new Set(moved.map((m) => frameOf(B.things.get(m)!)));
      const section =
        frames.size === 1 ? frameName(B, [...frames][0]!) : undefined;
      const all = (s: Side) =>
        `[${moved.map((m) => source(s.things.get(m))).join(',\n')}]`;
      push(
        draft(
          {
            verb: 'Rearranged',
            noun: 'element',
            count: moved.length,
            ...(section ? { place: section } : {}),
          },
          {
            kind: 'move',
            scope: 'element',
            ...(section ? { section } : {}),
            before: all(A),
            after: all(B),
          },
        ),
        moved,
      );
      continue;
    }
    const base = {
      scope: 'element' as const,
      ...at(b, B),
      before: source(a),
      after: source(b),
    };
    const content = d.reworded || d.restyled || d.edited;
    if (!content) {
      const told = say('Moved', b);
      if (d.reframed) {
        const to = frameOf(b);
        const what = told.name ?? counted(1, told.noun!);
        const dest = to
          ? `to ${frameName(B, to) ?? 'a frame'}`
          : `out of ${frameName(A, frameOf(a)) ?? 'its frame'}`;
        push(
          draft(
            { verb: 'Moved', name: `${what} ${dest}`, many: 'element' },
            { kind: 'move', ...base },
          ),
          [id],
        );
      } else {
        const resized =
          a.el.width !== b.el.width || a.el.height !== b.el.height;
        const still =
          Math.abs((a.el.x ?? 0) - (b.el.x ?? 0)) < 1 &&
          Math.abs((a.el.y ?? 0) - (b.el.y ?? 0)) < 1;
        push(
          draft(resized && still && !a.el.points ? say('Resized', b) : told, {
            kind: 'move',
            ...base,
          }),
          [id],
        );
      }
      continue;
    }
    const verb = d.edited ? 'Edited' : d.reworded ? 'Reworded' : 'Restyled';
    const w =
      d.reworded && a.words !== b.words ? words(a.words, b.words) : undefined;
    push(
      draft(say(verb, b.words.trim() || !a.words.trim() ? b : a), {
        kind: 'edit',
        ...base,
        ...(w ? { words: w } : {}),
      }),
      [id],
    );
  }

  const bg = (s: Side): string =>
    str(s.board.appState?.['viewBackgroundColor']).toLowerCase() || '#ffffff';
  let background: Draft | undefined;
  if (bg(A) !== bg(B)) {
    background = draft(
      { verb: 'Changed', name: 'the background' },
      { kind: 'edit', scope: 'element', before: bg(A), after: bg(B) },
    );
    drafts.push(background);
  }
  if (drafts.length > MAX_HUNKS) return undefined;

  return {
    drafts,
    undo: (chosen) => {
      const back = new Set([...chosen].flatMap((d) => covers.get(d) ?? []));
      const ownerOf = (e: El): string => {
        const c = str(e.containerId);
        return c &&
          (A.things.get(c)?.label === e || B.things.get(c)?.label === e)
          ? c
          : String(e.id);
      };
      const out = new Map<string, El>();
      for (const [id, e] of B.all) {
        if (!back.has(ownerOf(e))) out.set(id, e);
        else if (A.all.has(id)) {
          const next = { ...A.all.get(id)! };
          if (typeof e.version === 'number') bump(next, e, next);
          out.set(id, next);
        }
      }
      for (const [id, e] of A.all)
        if (back.has(ownerOf(e)) && !out.has(id)) out.set(id, { ...e });
      if (asked.size)
        for (const [id, e] of out) {
          const [a, b] = [A.all.get(id), B.all.get(id)];
          const g = stays(a, b);
          const d = g === undefined ? undefined : asked.get(g);
          if (!d) continue;
          const on = Boolean(choiceIn(chosen.has(d) ? a : b)!.chosen);
          if (on === Boolean(choiceIn(e)!.chosen)) continue;
          const next = withChosen(e, on);
          if (typeof next.version === 'number') bump(next, next);
          out.set(id, next);
        }
      const elements = repair(
        order([...B.all.keys()], [...A.all.keys()]).filter((id) => out.has(id)),
        out,
      );
      if (Array.isArray(JSON.parse(after)))
        return `${JSON.stringify(elements, null, 2)}\n`;
      const board: Board = { ...B.board, elements };
      if (background && chosen.has(background)) {
        board.appState = { ...B.board.appState };
        const was = A.board.appState?.['viewBackgroundColor'];
        if (was === undefined) delete board.appState['viewBackgroundColor'];
        else board.appState['viewBackgroundColor'] = was;
      }
      if (isObj(A.board.files)) {
        const files = { ...B.board.files };
        for (const e of elements)
          if (e.fileId && !files[e.fileId] && A.board.files[e.fileId])
            files[e.fileId] = A.board.files[e.fileId]!;
        if (!equal(files, B.board.files ?? {})) board.files = files;
      }
      return writeBoard(board);
    },
  };
}
