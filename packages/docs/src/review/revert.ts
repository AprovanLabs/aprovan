// Takes changes back out of a file, and combines several into one.
import { mergeBoardsStrictly } from '../board/model.js';
import { wholeFile, type Conflict, type Merged } from '../conflict.js';
import { merge, settle } from '../merge.js';
import { kindFor } from './diff.js';
import type { ReviewOptions, Step } from './types.js';

export interface Reverted {
  /** The content without the steps. Conflicts keep the current content. */
  text: string | null;
  /** Overlaps with later edits: `mine` is current, `theirs` is earlier. */
  conflicts: Conflict[];
  /** Present with conflicts, for `settle`. */
  merged?: Merged;
}

const MAX_MERGE = 2_000_000;

/** Joins steps that follow one another directly and drops empty ones. */
function runs(steps: Step[]): Step[] {
  const out: Step[] = [];
  for (const s of steps) {
    if (s.before === s.after) continue;
    const last = out.at(-1);
    if (last && last.after === s.before) last.after = s.after;
    else out.push({ before: s.before, after: s.after });
  }
  return out.filter((s) => s.before !== s.after);
}

function combine(
  base: string,
  mine: string,
  theirs: string,
  o: ReviewOptions,
  strict = false,
): Merged {
  if (mine === theirs || theirs === base) return { text: mine, conflicts: [] };
  if (mine === base) return { text: theirs, conflicts: [] };
  if (
    Math.max(base.length, mine.length, theirs.length) > MAX_MERGE &&
    kindFor(o) !== 'whiteboard'
  )
    return wholeFile(base, mine, theirs);
  if (strict && kindFor(o) === 'whiteboard')
    return mergeBoardsStrictly(base, mine, theirs);
  return merge(base, mine, theirs, o);
}

/** Carries the change from `from` to `to` over to `onto`. The change wins overlaps. */
function carry(
  onto: string | null,
  from: string | null,
  to: string | null,
  o: ReviewOptions,
): string | null {
  if (from === to) return onto;
  if (onto === from || onto === null || from === null || to === null) return to;
  const m = combine(from, onto, to, o);
  return m.conflicts.length ? settle(m, 'theirs', o) : m.text;
}

/**
 * The net effect of steps, oldest first. When others edited in between,
 * only these steps' own changes are applied to the first `before`.
 */
export function fold(steps: Step[], o: ReviewOptions = {}): Step {
  const first = steps[0];
  if (!first) return { before: null, after: null };
  let after = first.before;
  for (const s of runs(steps)) after = carry(after, s.before, s.after, o);
  return { before: first.before, after };
}

function whole(
  base: string | null,
  mine: string | null,
  theirs: string | null,
): Reverted {
  const merged = wholeFile(base ?? '', mine ?? '', theirs ?? '');
  const absent = (
    [
      ['base', base],
      ['mine', mine],
      ['theirs', theirs],
    ] as const
  )
    .filter(([, v]) => v === null)
    .map(([k]) => k);
  if (absent.length) merged.conflicts[0]!.absent = absent;
  return { text: mine, conflicts: merged.conflicts, merged };
}

const clean = (text: string | null): Reverted => ({ text, conflicts: [] });

/**
 * Takes steps, given oldest first, out of `current` and keeps edits made
 * since. A file deleted since stays deleted.
 */
export function revert(
  current: string | null,
  steps: Step[],
  o: ReviewOptions = {},
): Reverted {
  const list = runs(steps);
  let now = current;
  for (let i = list.length - 1; i >= 0; i--) {
    const { before, after } = list[i]!;
    if (now === after) {
      now = before;
      continue;
    }
    if (now === before) continue;
    if (now === null) return clean(null);
    if (before === null || after === null) return whole(after, now, before);
    let m = combine(after, now, before, o, true);
    if (!m.conflicts.length) {
      now = m.text;
      continue;
    }
    // Older steps join this one, so every overlap is settled at once.
    if (i > 0) {
      let target: string | null = before;
      for (let k = i - 1; k >= 0; k--)
        target = carry(target, list[k]!.after, list[k]!.before, o);
      if (target === null) return whole(after, now, null);
      m = combine(after, now, target, o, true);
      if (!m.conflicts.length) return clean(m.text);
    }
    return { text: m.text, conflicts: m.conflicts, merged: m };
  }
  return clean(now);
}
