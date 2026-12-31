// Word by word comparison, and plain wording for changes.
import { align, gaps } from '../align.js';
import type { Draft, Piece, Say } from './types.js';

const MAX_WORDS = 20_000;
const TOKEN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{N}\p{M}_]+(?:['’.,-][\p{L}\p{N}\p{M}_]+)*|\s+|[^\s]/gu;

export const tokens = (s: string): string[] => s.match(TOKEN) ?? [];

const blank = (s: string): boolean => !s.trim();

/** Word by word pieces. `same` with `del` gives `a`, with `add` gives `b`. */
export function words(a: string, b: string): Piece[] | undefined {
  if (a.length + b.length > MAX_WORDS * 4) return undefined;
  const [x, y] = [tokens(a), tokens(b)];
  if (x.length + y.length > MAX_WORDS) return undefined;
  const runs: { same: string; del: string; add: string }[] = [];
  let at = 0;
  for (const g of gaps(align(x, y, 600), y.length)) {
    if (g.from > at)
      runs.push({ same: x.slice(at, g.from).join(''), del: '', add: '' });
    runs.push({
      same: '',
      del: x.slice(g.from, g.to).join(''),
      add: y.slice(g.start, g.end).join(''),
    });
    at = g.to;
  }
  if (at < x.length)
    runs.push({ same: x.slice(at).join(''), del: '', add: '' });

  // A space or a lone short word between two edits reads as part of them.
  const out: typeof runs = [];
  runs.forEach((r, i) => {
    const prev = out.at(-1);
    if (prev && !prev.same) {
      if (!r.same) {
        prev.del += r.del;
        prev.add += r.add;
        return;
      }
      const next = runs[i + 1];
      if (
        next &&
        (blank(r.same) ||
          (r.same.trim().length <= 3 &&
            (prev.del.length + prev.add.length > 12 ||
              next.del.length + next.add.length > 12) &&
            prev.del &&
            prev.add &&
            next.del &&
            next.add))
      ) {
        prev.del += r.same;
        prev.add += r.same;
        return;
      }
    }
    out.push({ ...r });
  });

  const pieces: Piece[] = [];
  const push = (kind: Piece['kind'], text: string): void => {
    if (!text) return;
    const last = pieces.at(-1);
    if (last?.kind === kind) last.text += text;
    else pieces.push({ kind, text });
  };
  for (const r of out) {
    push('same', r.same);
    push('del', r.del);
    push('add', r.add);
  }
  return pieces;
}

/** The words of a text, for comparing likeness. */
export function bag(s: string): Map<string, number> {
  const out = new Map<string, number>();
  const t = s.slice(0, 4000).toLowerCase();
  const list = (t.match(/[\p{L}\p{N}]+/gu) ?? []).slice(0, 600);
  // Short texts compare better by pairs of letters.
  const items =
    list.length < 4
      ? Array.from({ length: Math.max(0, t.length - 1) }, (_, i) =>
          t.slice(i, i + 2),
        )
      : list;
  for (const w of items) out.set(w, (out.get(w) ?? 0) + 1);
  return out;
}

/** How alike two bags are, from 0 to 1. */
export function likeness(
  a: Map<string, number>,
  b: Map<string, number>,
): number {
  let [n, m, both] = [0, 0, 0];
  for (const [w, c] of a) {
    n += c;
    both += Math.min(c, b.get(w) ?? 0);
  }
  for (const c of b.values()) m += c;
  return n + m ? (2 * both) / (n + m) : 1;
}

// ---- Wording ----

export const oneLine = (s: string): string => s.replace(/\s+/gu, ' ').trim();

export function clip(s: string, max = 40): string {
  const t = oneLine(s.slice(0, max * 4));
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max / 2 ? cut.slice(0, space) : cut).replace(/[\s,;:.]+$/u, '')}…`;
}

export const quoted = (s: string): string =>
  `“${clip(s).replace(/(?<!\.)[.,;:]$/u, '')}”`;

const PLURAL: Record<string, string> = {
  code: 'code blocks',
  text: 'pieces of text',
  HTML: 'HTML blocks',
  'piece of text': 'pieces of text',
  entry: 'entries',
  box: 'boxes',
};

export function counted(n: number, noun: string): string {
  if (n !== 1) return `${n} ${PLURAL[noun] ?? `${noun}s`}`;
  if (noun === 'code' || noun === 'text' || noun === 'HTML') return noun;
  return `${/^[aeiou]/iu.test(noun) ? 'an' : 'a'} ${noun}`;
}

export function list(items: string[], max = 3): string {
  if (items.length <= 1) return items[0] ?? '';
  const shown =
    items.length > max
      ? [...items.slice(0, max - 1), `${items.length - max + 1} more`]
      : items;
  return `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`;
}

const prep = (verb: string): string =>
  verb === 'Added' ? 'to' : verb === 'Removed' ? 'from' : 'in';

const lower = (s: string): string => s[0]!.toLowerCase() + s.slice(1);

function object(s: Say): string {
  const what = s.name ?? counted(s.count ?? 1, s.noun ?? 'change');
  return s.place ? `${what} ${prep(s.verb)} ${s.place}` : what;
}

export const labelOf = (s: Say): string => `${s.verb} ${object(s)}`;

/** Several counted things as one. */
export function tally(says: Say[]): Say {
  const first = says[0]!;
  const nouns = new Set(says.map((s) => s.noun));
  const places = new Set(says.map((s) => s.place));
  const count = says.reduce((n, s) => n + (s.count ?? 1), 0);
  const noun =
    nouns.size === 1 && first.noun ? first.noun : (first.many ?? 'item');
  return {
    verb: first.verb,
    noun,
    count,
    ...(places.size === 1 && first.place ? { place: first.place } : {}),
  };
}

/** One phrase for everything in a section. */
function inWhole(whole: string, says: Say[]): Say {
  const opens = says.find((s) => s.opens);
  if (opens) return { verb: opens.verb, name: opens.name ?? whole };
  if (says.length === 1) return says[0]!;
  const verb = says[0]!.verb;
  if (
    (verb === 'Added' || verb === 'Removed') &&
    says.every((s) => s.verb === verb && s.noun && !s.name)
  )
    return { ...tally(says), place: whole };
  return { verb: 'Edited', name: whole };
}

/** All changes in one phrase. */
export function summaryOf(drafts: Draft[]): string {
  if (!drafts.length) return 'No changes';
  if (drafts.length === 1) return drafts[0]!.label;

  const groups = new Map<string | Say, Say[]>();
  const given = drafts.filter((d) => d.scope === 'answer');
  const mixed = new Set(given.map((d) => d.say.verb)).size > 1;
  if (mixed)
    groups.set('answers', [
      { verb: 'Updated', noun: 'answer', count: given.length },
    ]);
  for (const { say, scope } of drafts) {
    if (mixed && scope === 'answer') continue;
    const key = say.whole
      ? `w:${say.whole}`
      : say.name
        ? say
        : `n:${say.verb}:${say.place ?? ''}`;
    const g = groups.get(key);
    if (g) g.push(say);
    else groups.set(key, [say]);
  }
  const says = [...groups.values()].map((g) =>
    g[0]!.whole ? inWhole(g[0]!.whole, g) : g.length > 1 ? tally(g) : g[0]!,
  );

  const byVerb = new Map<string, Say[]>();
  for (const s of says) {
    const g = byVerb.get(s.verb);
    if (g) g.push(s);
    else byVerb.set(s.verb, [s]);
  }
  const clauses = [...byVerb].map(([verb, g]) => {
    if (g.length === 1) return `${verb} ${object(g[0]!)}`;
    const named = [...new Set(g.filter((s) => s.name).map(object))];
    if (named.length > 3 && g.every((s) => s.many))
      return `${verb} ${counted(named.length, g[0]!.many!)}`;
    const rest = g.filter((s) => !s.name);
    const parts = rest.length ? [...named, object(tally(rest))] : named;
    return `${verb} ${list(parts)}`;
  });
  const shown =
    clauses.length > 3
      ? [...clauses.slice(0, 2), 'Made other changes']
      : clauses;
  const [first, ...more] = shown;
  const all = [first!, ...more.map(lower)];
  return all.length === 1
    ? all[0]!
    : all.some((c) => c.includes(' and '))
      ? `${all.slice(0, -1).join(', ')}, and ${all.at(-1)}`
      : `${all.slice(0, -1).join(', ')} and ${all.at(-1)}`;
}
