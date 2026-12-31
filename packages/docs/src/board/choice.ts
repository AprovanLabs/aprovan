// Choices on a whiteboard. Elements that carry `customData.choice` with the
// same `group` are the options of one question.
import type { Answer, Value } from '../answer.js';
import { DocError } from '../types.js';
import {
  blockIn,
  bump,
  embedIn,
  isObj,
  live,
  parseBoard,
  readBoard,
  writeBoard,
  type Board,
  type BoardElement as Obj,
} from './model.js';

/** What `customData.choice` holds on one element. */
export interface BoardChoice {
  /** Elements in one group answer one question. */
  group: string;
  /** Names this option. */
  label?: string;
  /** Names the question. One element in the group is enough. */
  title?: string;
  chosen?: boolean;
  recommended?: boolean;
  /** Several options in the group may be chosen. */
  many?: boolean;
}

const TEXTS = ['label', 'title'] as const;
const FLAGS = ['chosen', 'recommended', 'many'] as const;
const FIELDS: string[] = ['group', ...TEXTS, ...FLAGS];
const MAX_FIELD = 500;

const fail = (why: string): never => {
  throw new DocError('invalid', `Whiteboard: ${why}`);
};

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** The choice an element carries, if it carries a usable one. */
export function choiceIn(e: Obj | null | undefined): BoardChoice | undefined {
  const c = isObj(e?.customData) ? e.customData.choice : undefined;
  if (!isObj(c) || !text(c.group)) return undefined;
  const out: BoardChoice = { group: text(c.group) };
  for (const k of TEXTS) if (text(c[k])) out[k] = text(c[k]);
  for (const k of FLAGS) if (c[k] === true) out[k] = true;
  return out;
}

/** Checks a `choice` written in the short form. */
export function checkChoice(raw: unknown): BoardChoice {
  const shape =
    'choice is {group, label?, title?, chosen?, recommended?, many?}';
  if (!isObj(raw)) return fail(shape);
  const extra = Object.keys(raw).find((k) => !FIELDS.includes(k));
  if (extra) fail(`choice has no "${extra}". ${shape}`);
  if (!text(raw.group)) fail(`choice needs a group. ${shape}`);
  const out: BoardChoice = { group: text(raw.group) };
  if (out.group.length > MAX_FIELD) fail('choice.group is too long');
  for (const k of TEXTS) {
    const v = raw[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'string') fail(`choice.${k} must be text`);
    if (v.length > MAX_FIELD) fail(`choice.${k} is too long`);
    if (text(v)) out[k] = text(v);
  }
  for (const k of FLAGS) {
    const v = raw[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'boolean') fail(`choice.${k} must be true or false`);
    if (v) out[k] = true;
  }
  return out;
}

/** `customData` with `choice` set or removed. */
export function withChoice(
  data: unknown,
  choice: BoardChoice | undefined,
): Obj {
  const all: Obj = isObj(data) ? data : {};
  if (choice) {
    const was = choiceIn({ customData: all });
    const same =
      was && FIELDS.every((k) => all.choice[k] === (choice as Obj)[k]);
    return { ...all, choice: same ? all.choice : choice };
  }
  const { choice: _, ...rest } = all;
  return rest;
}

function mark(e: Obj, chosen: boolean): boolean {
  const c = e.customData.choice as Obj;
  if ((c.chosen === true) === chosen) return false;
  const { chosen: _, ...rest } = c;
  e.customData = {
    ...e.customData,
    choice: chosen ? { ...rest, chosen } : rest,
  };
  return true;
}

interface Member {
  id: string;
  e: Obj;
  c: BoardChoice;
}

function groups(all: Obj[]): Map<string, Member[]> {
  const out = new Map<string, Member[]>();
  for (const e of all) {
    const c = choiceIn(e);
    if (!c || e.id === undefined || e.id === null) continue;
    const list = out.get(c.group) ?? [];
    list.push({ id: String(e.id), e, c });
    out.set(c.group, list);
  }
  return out;
}

const isMany = (g: Member[]): boolean => g.some((m) => m.c.many);

/**
 * After an authoring edit, an option newly chosen in a single-choice group
 * replaces the one chosen before.
 */
export function settleChoices(all: Obj[], before: Obj[]): void {
  const old = new Map(before.map((e) => [String(e.id), choiceIn(e)]));
  for (const [group, g] of groups(all)) {
    if (isMany(g)) continue;
    const chosen = g.filter((m) => m.c.chosen);
    if (chosen.length < 2) continue;
    const fresh = chosen.filter((m) => {
      const was = old.get(m.id);
      return !(was?.chosen && was.group === group);
    });
    if (fresh.length > 1)
      fail(
        `only one element in "${group}" can be chosen. Add many: true to allow several`,
      );
    if (fresh.length)
      for (const m of chosen)
        if (m !== fresh[0]) {
          mark(m.e, false);
          bump(m.e, m.e);
        }
  }
}

const flat = (v: unknown): string => text(v).replace(/\s+/gu, ' ');

function nameFor(m: Member, held: Map<string, string>): string {
  const { e, c, id } = m;
  const words =
    c.label ||
    held.get(id) ||
    (e.type === 'text' ? flat(e.originalText || e.text) : '') ||
    flat(e.name) ||
    flat(blockIn(e)?.label);
  if (words) return words;
  const of = embedIn(e)?.of;
  return of ? (of.split('/').pop() || of).replace(/\.[^.]*$/u, '') || of : id;
}

/** The questions a whiteboard asks, in the order its elements come. */
export function boardAnswers(board: Board | string): Answer[] {
  if (typeof board === 'string' && !board.includes('"choice"')) return [];
  const d = typeof board === 'string' ? readBoard(board) : board;
  if (!d) return [];
  const all = live(d);
  const found = groups(all);
  if (!found.size) return [];
  const held = new Map<string, string>();
  for (const e of all)
    if (e.type === 'text' && e.containerId)
      held.set(String(e.containerId), flat(e.originalText || e.text));
  return [...found].map(([group, g]): Answer => {
    const many = isMany(g);
    const pick = (k: 'chosen' | 'recommended'): Value | undefined => {
      const ids = g.filter((m) => m.c[k]).map((m) => m.id);
      return !ids.length ? undefined : many ? ids : ids[0];
    };
    const recommended = pick('recommended');
    return {
      name: group,
      label: g.find((m) => m.c.title)?.c.title ?? group,
      type: many ? 'list' : 'enum',
      value: pick('chosen') ?? null,
      ...(recommended !== undefined ? { recommended } : {}),
      options: g.map((m) => ({ value: m.id, label: nameFor(m, held) })),
      at: g[0]!.id,
    };
  });
}

/** Chooses elements by id for each group. `null` clears a group. */
export function chooseOnBoard(
  source: string,
  values: Record<string, Value | null>,
): string {
  const d = parseBoard(source);
  const found = groups(live(d));
  let changed = false;
  for (const [group, value] of Object.entries(values)) {
    const g = found.get(group);
    if (!g)
      throw new DocError(
        'not-found',
        `Whiteboard: there is no choice "${group}"`,
      );
    const many = isMany(g);
    const ids = g.map((m) => m.id);
    let want: unknown[] = [];
    if (value !== null) {
      if (many) {
        if (!Array.isArray(value))
          throw new DocError('invalid', `${group} must be a list`);
        want = value;
      } else want = [value];
      if (!want.every((x) => typeof x === 'string' && ids.includes(x)))
        throw new DocError(
          'invalid',
          `${group} must ${many ? 'hold only' : 'be one of'} ${ids.join(', ')}`,
        );
    }
    for (const m of g)
      if (mark(m.e, want.includes(m.id))) {
        bump(m.e, m.e);
        changed = true;
      }
  }
  return changed ? writeBoard(d) : source;
}
